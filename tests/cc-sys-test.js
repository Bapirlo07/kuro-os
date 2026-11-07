// gjs -m tests/cc-sys-test.js: Control Centre system calls answer, time out and report instead of hanging
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import system from 'system';
import * as S from '../control-centre/bapirlo-control-centre@bapirlo-os/sys.js';

let fails = 0;
const ok = (c, msg) => {
    print(`${c ? 'ok  ' : 'FAIL'} ${msg}`);
    if (!c)
        fails++;
};
const now = () => GLib.get_monotonic_time() / 1000;
const loop = new GLib.MainLoop(null, false);
(async () => {
    let r = await S.run(['true']);
    ok(r.ok && r.code === 0, 'success');
    r = await S.run(['sh', '-c', 'exit 3']);
    ok(!r.ok && r.code === 3 && /exit 3/.test(r.message), 'failure reports its exit code');
    r = await S.run(['/nonexistent/kuro-tool']);
    ok(!r.ok && r.notFound && /not installed/.test(r.message), 'missing program: an answer, not a throw');
    let t = now();
    r = await S.run(['sleep', '30'], {timeoutMs: 200});
    ok(r.timedOut && !r.ok && now() - t < 2000, 'a hung command is killed at its limit');
    r = await S.run(['sh', '-c', 'echo hello'], {capture: true});
    ok(r.ok && r.out.trim() === 'hello', 'captures output');
    const c = new Gio.Cancellable();
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 100, () => {
        c.cancel();
        return GLib.SOURCE_REMOVE;
    });
    t = now();
    r = await S.run(['sleep', '30'], {cancellable: c, timeoutMs: 0});
    ok(r.cancelled && !r.ok && now() - t < 2000, 'cancel ends the wait and the process');

    const dir = GLib.dir_make_tmp('kuro-sys-XXXXXX');
    const file = `${dir}/a.json`;
    GLib.file_set_contents(file, '{"x": 1}\n');
    ok((await S.readText(file)) === '{"x": 1}', 'reads a file');
    ok((await S.readJson(file)).x === 1, 'reads JSON');
    GLib.file_set_contents(`${dir}/bad`, '{oops');
    ok((await S.readJson(`${dir}/bad`)) === null, 'bad JSON: null, not a throw');
    ok((await S.readText(`${dir}/none`)) === null, 'missing file: null');
    ok((await S.listDir(dir)).sort().join() === 'a.json,bad', 'lists a folder');
    ok((await S.listDir(`${dir}/none`)) === null, 'missing folder: null');
    ok(await S.exists(file), 'exists');
    ok(!(await S.exists(`${dir}/none`)), 'does not exist');

    // a FIFO with no writer blocks forever: the read must give up at its limit
    await S.run(['mkfifo', `${dir}/fifo`]);
    t = now();
    ok((await S.readText(`${dir}/fifo`, {timeoutMs: 200})) === null && now() - t < 1500, 'a hung read gives up at its limit');
    // unblock the worker thread so the test can exit cleanly
    S.run(['sh', '-c', `echo x > '${dir}/fifo'`], {timeoutMs: 500});
    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
        GLib.spawn_command_line_async(`rm -rf '${dir}'`);
        print(fails ? `${fails} FAILED` : 'all passed');
        loop.quit();
        return GLib.SOURCE_REMOVE;
    });
})().catch(e => {
    print(`FAIL threw: ${e}\n${e.stack}`);
    fails++;
    loop.quit();
});
loop.run();
system.exit(fails ? 1 : 0);
