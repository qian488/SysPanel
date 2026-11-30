"""用纯 ctypes 抓取指定窗口的屏幕内容，保存为 BMP（无需第三方库）。"""

import ctypes
import ctypes.wintypes as wt
import sys

user32 = ctypes.windll.user32
gdi32 = ctypes.windll.gdi32

try:
    ctypes.windll.shcore.SetProcessDpiAwareness(2)
except Exception:
    try:
        user32.SetProcessDPIAware()
    except Exception:
        pass


class RECT(ctypes.Structure):
    _fields_ = [
        ("left", ctypes.c_long),
        ("top", ctypes.c_long),
        ("right", ctypes.c_long),
        ("bottom", ctypes.c_long),
    ]


class BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", wt.DWORD),
        ("biWidth", ctypes.c_long),
        ("biHeight", ctypes.c_long),
        ("biPlanes", wt.WORD),
        ("biBitCount", wt.WORD),
        ("biCompression", wt.DWORD),
        ("biSizeImage", wt.DWORD),
        ("biXPelsPerMeter", ctypes.c_long),
        ("biYPelsPerMeter", ctypes.c_long),
        ("biClrUsed", wt.DWORD),
        ("biClrImportant", wt.DWORD),
    ]


def find_window(title):
    """优先找顶层、可见、尺寸合理的窗口，跳过 WebView2 的内部子窗口。"""
    user32.FindWindowW.restype = wt.HWND
    user32.FindWindowW.argtypes = [wt.LPCWSTR, wt.LPCWSTR]

    candidates = []

    @ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)
    def cb(h, _):
        n = user32.GetWindowTextLengthW(h)
        if not n:
            return True
        buf = ctypes.create_unicode_buffer(n + 1)
        user32.GetWindowTextW(h, buf, n + 1)
        if title.lower() not in buf.value.lower():
            return True
        if not user32.IsWindowVisible(h):
            return True
        cls = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(h, cls, 256)
        r = RECT()
        user32.GetWindowRect(h, ctypes.byref(r))
        w, hh = r.right - r.left, r.bottom - r.top
        # 排除同名的资源管理器窗口，只要 Tauri 自己的窗口
        tauri = "tauri" in cls.value.lower()
        candidates.append((1 if tauri else 0, w * hh, h, w, hh, r.left, r.top))
        return True

    user32.EnumWindows(cb, 0)
    if not candidates:
        return 0
    candidates.sort(reverse=True)
    for is_tauri, area, h, w, hh, _, _ in candidates:
        if is_tauri and w > 250 and hh > 250:
            print(f"pick hwnd={h} size={w}x{hh}")
            return h
    return 0


def capture(hwnd, out_path, pad=24):
    r = RECT()
    user32.GetWindowRect(hwnd, ctypes.byref(r))
    x, y = r.left - pad, r.top - pad
    w, h = (r.right - r.left) + pad * 2, (r.bottom - r.top) + pad * 2
    if w <= 0 or h <= 0:
        raise SystemExit("window rect invalid")

    screen = user32.GetDC(0)
    mem = gdi32.CreateCompatibleDC(screen)
    bmp = gdi32.CreateCompatibleBitmap(screen, w, h)
    gdi32.SelectObject(mem, bmp)
    # CAPTUREBLT 让 BitBlt 能抓到分层/透明窗口
    ok = gdi32.BitBlt(mem, 0, 0, w, h, screen, x, y, 0x40CC0020)
    if not ok:
        user32.PrintWindow(hwnd, mem, 2)

    bi = BITMAPINFOHEADER()
    bi.biSize = ctypes.sizeof(BITMAPINFOHEADER)
    bi.biWidth = w
    bi.biHeight = -h  # 负数 = top-down
    bi.biPlanes = 1
    bi.biBitCount = 32
    bi.biCompression = 0
    bi.biSizeImage = w * h * 4

    buf = ctypes.create_string_buffer(w * h * 4)
    gdi32.GetDIBits(mem, bmp, 0, h, buf, ctypes.byref(bi), 0)

    # BMP 文件头
    file_size = 54 + w * h * 4
    header = bytearray()
    header += b"BM"
    header += file_size.to_bytes(4, "little")
    header += (0).to_bytes(4, "little")
    header += (54).to_bytes(4, "little")
    header += (40).to_bytes(4, "little")
    header += w.to_bytes(4, "little", signed=True)
    header += (-h).to_bytes(4, "little", signed=True)
    header += (1).to_bytes(2, "little")
    header += (32).to_bytes(2, "little")
    header += (0).to_bytes(4, "little")
    header += (w * h * 4).to_bytes(4, "little")
    header += (2835).to_bytes(4, "little")
    header += (2835).to_bytes(4, "little")
    header += (0).to_bytes(4, "little")
    header += (0).to_bytes(4, "little")

    with open(out_path, "wb") as f:
        f.write(bytes(header))
        f.write(buf.raw)

    gdi32.DeleteObject(bmp)
    gdi32.DeleteDC(mem)
    user32.ReleaseDC(0, screen)
    print(f"saved {out_path} {w}x{h} from {x},{y}")


if __name__ == "__main__":
    title = sys.argv[1] if len(sys.argv) > 1 else "Panel"
    out = sys.argv[2] if len(sys.argv) > 2 else "live.bmp"
    hwnd = find_window(title)
    if not hwnd:
        raise SystemExit("window not found")
    capture(hwnd, out)
