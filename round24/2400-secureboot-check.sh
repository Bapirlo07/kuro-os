#!/usr/bin/env bash
# Kuro OS round 24 — READ-ONLY look at the boot chain before Secure Boot. Changes nothing.
#   sudo bash ~/bapirlo-os/round24/2400-secureboot-check.sh
[ "$(id -u)" -eq 0 ] || { echo "Run with sudo."; exit 1; }
ESP=/boot/efi
ms() { grep -aqE 'Microsoft Windows Production PCA|Windows UEFI CA 2023|Microsoft Corporation UEFI CA' "$1" && echo "MS-signed" || echo "not-MS"; }
id_of() { local f=$1 h; h=$(sha256sum "$f" | cut -c1-12)
  local kind=other
  grep -aq 'GNU GRUB' "$f" && kind=GRUB
  grep -aq -i 'limine' "$f" && kind=Limine
  grep -aq 'BOOTMGR\|bootmgr.efi\|Windows Boot Manager' "$f" && [ $kind = other ] && kind=WindowsBootMgr
  printf '%-58s %8s  %-15s %-9s %s\n' "${f#$ESP/}" "$(stat -c%s "$f")" "$kind" "$(ms "$f")" "$h"; }
echo "== EFI files on the ESP"; find "$ESP/EFI" -iname '*.efi' -type f | sort | while read -r f; do id_of "$f"; done
echo; echo "== ESP free"; df -h "$ESP" | tail -1
echo; echo "== firmware"; efibootmgr | sed -n '1,4p'
for v in SecureBoot SetupMode; do printf '%s=' $v; od -An -t u1 /sys/firmware/efi/efivars/$v-* | awk '{print $NF}'; done
echo; echo "== grub.cfg windows / chain entries"; grep -nE "menuentry|chainloader|insmod" /boot/grub/grub.cfg | grep -iE "windows|chain|menuentry 'Kuro" | head -12
echo; echo "== grub modules used"; grep -oE 'insmod [a-z0-9_]+' /boot/grub/grub.cfg /boot/grub/themes/*/theme.txt 2>/dev/null | awk '{print $2}' | sort -u | tr '\n' ' '; echo
echo; echo "== limine config"; ls "$ESP"/limine* "$ESP"/EFI/limine/ 2>/dev/null; cat "$ESP"/limine.conf "$ESP"/EFI/limine/limine.conf 2>/dev/null | head -20
echo; echo "== kernels"; ls -la /boot/vmlinuz-* ; pacman -Q grub sbctl 2>&1
echo; echo "== tpm"; ls /sys/class/tpm/; cat /sys/class/tpm/tpm0/tpm_version_major 2>/dev/null
