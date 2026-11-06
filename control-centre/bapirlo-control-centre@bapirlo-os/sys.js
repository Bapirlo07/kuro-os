// Kuro Control Centre: every system call goes through here, so none can stall the shell.
// Nothing runs on the shell's main loop, every wait has a limit, and nothing rejects: callers get a result to check.
// No Shell imports, so tests/cc-sys-test.js can run this under plain gjs.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const decoder = new TextDecoder();

// Run a command and wait for it, up to timeoutMs (then it's killed; 0 = no limit).
// -> {ok, code, out, timedOut, cancelled, notFound, message}
export function run(argv, {timeoutMs = 5000, capture = false, cancellable = null} = {}) {
    return new Promise(resolve => {
        const flags = capture
            ? Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            : Gio.SubprocessFlags.STDOUT_SILENCE | Gio.SubprocessFlags.STDERR_SILENCE;
        let proc;
        try {
            proc = Gio.Subprocess.new(argv, flags);
        } catch (e) {
            resolve({ok: false, code: -1, out: '', timedOut: false, cancelled: false, notFound: true,
                message: `${GLib.path_get_basename(argv[0])} is not installed`});
            return;
        }
        let timedOut = false;
        let timer = 0;
        if (timeoutMs > 0) {
            timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
                timer = 0;
                timedOut = true;
                proc.force_exit();
                return GLib.SOURCE_REMOVE;
            });
        }
        const cancelId = cancellable?.connect(() => proc.force_exit()) ?? 0;
        const finish = out => {
            if (timer)
                GLib.source_remove(timer);
            if (cancelId && !cancellable.is_cancelled())   // disconnecting during a cancel would deadlock
                cancellable.disconnect(cancelId);
            const exited = proc.get_identifier() === null;
            const cancelled = !!cancellable?.is_cancelled();
            const ok = exited && !timedOut && !cancelled && proc.get_successful();
            const code = exited && proc.get_if_exited() ? proc.get_exit_status() : -1;
            const name = GLib.path_get_basename(argv[0]);
            resolve({ok, code, out, timedOut, cancelled, notFound: false,
                message: timedOut ? `${name} did not answer in time` : `${name} failed (exit ${code})`});
        };
        // our own cancellable is left out on purpose: force_exit above ends the wait, so the exit status is real
        if (capture) {
            proc.communicate_utf8_async(null, null, (p, res) => {
                let out = '';
                try {
                    [, out] = p.communicate_utf8_finish(res);
                } catch {}
                finish(out ?? '');
            });
        } else {
            proc.wait_async(null, (p, res) => {
                try {
                    p.wait_finish(res);
                } catch {}
                finish('');
            });
        }
    });
}

// a promise's answer, or `fallback` after timeoutMs. A hung kernel read can't be interrupted, only stopped waiting for.
function limited(start, timeoutMs, fallback, cancellable) {
    return new Promise(resolve => {
        const inner = new Gio.Cancellable();
        let settled = false, timer = 0, cancelId = 0;
        const settle = value => {
            if (settled)
                return;
            settled = true;
            if (timer)
                GLib.source_remove(timer);
            if (cancelId && !cancellable.is_cancelled())   // disconnecting during a cancel would deadlock
                cancellable.disconnect(cancelId);
            resolve(value);
        };
        timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
            timer = 0;
            inner.cancel();
            settle(fallback);
            return GLib.SOURCE_REMOVE;
        });
        cancelId = cancellable?.connect(() => {
            inner.cancel();
            settle(fallback);
        }) ?? 0;
        start(inner, settle);
    });
}

// a file's text, trimmed, or null if it can't be read in time
export function readText(path, {timeoutMs = 2000, cancellable = null} = {}) {
    return limited((inner, settle) => {
        Gio.File.new_for_path(path).load_contents_async(inner, (f, res) => {
            try {
                const [, bytes] = f.load_contents_finish(res);
                settle(decoder.decode(bytes).trim());
            } catch {
                settle(null);
            }
        });
    }, timeoutMs, null, cancellable);
}

export async function readJson(path, opts = {}) {
    const text = await readText(path, opts);
    if (text === null)
        return null;
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

// names inside a folder, or null if it can't be listed in time
export function listDir(path, {timeoutMs = 3000, cancellable = null} = {}) {
    return limited((inner, settle) => {
        Gio.File.new_for_path(path).enumerate_children_async('standard::name', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, inner, (f, res) => {
                let en;
                try {
                    en = f.enumerate_children_finish(res);
                } catch {
                    settle(null);
                    return;
                }
                const names = [];
                const more = () => en.next_files_async(64, GLib.PRIORITY_DEFAULT, inner, (e, r) => {
                    try {
                        const infos = e.next_files_finish(r);
                        if (!infos.length) {
                            settle(names);
                            return;
                        }
                        infos.forEach(i => names.push(i.get_name()));
                        more();
                    } catch {
                        settle(null);
                    }
                });
                more();
            });
    }, timeoutMs, null, cancellable);
}

export function exists(path, {timeoutMs = 1000} = {}) {
    return limited((inner, settle) => {
        Gio.File.new_for_path(path).query_info_async('standard::type', Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT, inner, (f, res) => {
                try {
                    f.query_info_finish(res);
                    settle(true);
                } catch {
                    settle(false);
                }
            });
    }, timeoutMs, false, null);
}
