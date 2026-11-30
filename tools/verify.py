"""端到端验证：启动 Panel.exe，记录窗口位置轨迹，并在停靠瞬间抓图。

一次进程内完成，避免人工调用之间的延迟掩盖启动动画。
"""

import ctypes
import ctypes.wintypes as wt
import os
import shutil
import subprocess
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import shot  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
EXE = os.path.join(ROOT, "Panel.exe")
APP_DATA = os.path.join(os.environ["LOCALAPPDATA"], "com.panel.monitor")

user32 = ctypes.windll.user32
try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    pass


def kill_all():
    subprocess.run(
        ["taskkill", "/IM", "panel.exe", "/F"],
        capture_output=True,
        check=False,
    )


def rect(hwnd):
    r = shot.RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(r))
    return r.left, r.top, r.right - r.left, r.bottom - r.top


def main():
    kill_all()
    time.sleep(0.8)
    shutil.rmtree(APP_DATA, ignore_errors=True)

    proc = subprocess.Popen([EXE], cwd=ROOT)
    t0 = time.time()

    hwnd = 0
    while time.time() - t0 < 15:
        hwnd = shot.find_window("Panel")
        if hwnd:
            break
        time.sleep(0.03)

    if not hwnd:
        proc.kill()
        raise SystemExit("FAIL: window never appeared")

    print("window appeared at t=%.2fs" % (time.time() - t0))

    prev = None
    changes = []
    shot_at = t0 + 2.6
    while time.time() - t0 < 14:
        key = rect(hwnd)[:2]
        if key != prev:
            changes.append((time.time() - t0, key))
            prev = key
        if time.time() >= shot_at and shot_at > 0:
            shot_at = -1
            shot.capture(hwnd, os.path.join(ROOT, "verify-docked.bmp"))
            print("captured at t=%.2fs pos=%d,%d" % (time.time() - t0, key[0], key[1]))
        time.sleep(0.03)

    print("\n--- 位置轨迹 ---")
    for t, (x, y) in changes:
        vis = 1920 - x
        state = "HIDDEN" if x >= 1900 else ("DOCKED" if x > 1500 else "MOVE")
        print("t=%5.2fs pos=%-10s visible=%3dpx  %s" % (t, "%d,%d" % (x, y), vis, state))

    x, y, w, h = rect(hwnd)
    print("\n--- 终态 ---")
    print("pos=%d,%d size=%dx%d 屏幕内可见=%dpx" % (x, y, w, h, 1920 - x))

    proc.terminate()
    time.sleep(0.5)
    kill_all()


if __name__ == "__main__":
    main()
