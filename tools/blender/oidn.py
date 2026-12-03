"""OpenImageDenoise for Cycles RGB atlas buffers on macOS."""
import ctypes as c
from pathlib import Path

import bpy


def denoise(rgb, size, threads):
    library = Path(bpy.app.binary_path).parents[1] / "Resources/lib/libOpenImageDenoise.dylib"
    oidn = c.CDLL(str(library))

    def api(name, result, *args):
        fn = getattr(oidn, "oidn" + name)
        fn.restype, fn.argtypes = result, args
        return fn

    ptr, string, size_t = c.c_void_p, c.c_char_p, c.c_size_t
    device = api("NewDevice", ptr, c.c_int)(1)  # OIDN_DEVICE_TYPE_CPU
    api("SetDeviceInt", None, ptr, string, c.c_int)(device, b"numThreads", threads)
    api("CommitDevice", None, ptr)(device)
    lightmap = api("NewFilter", ptr, ptr, string)(device, b"RT")
    api("SetFilterBool", None, ptr, string, c.c_bool)(lightmap, b"hdr", True)
    set_image = api("SetSharedFilterImage", None, ptr, string, ptr, c.c_int,
                    size_t, size_t, size_t, size_t, size_t)
    for channel in (b"color", b"output"):
        set_image(lightmap, channel, rgb.ctypes.data, 3, size, size, 0, 0, 0)  # OIDN_FORMAT_FLOAT3
    api("CommitFilter", None, ptr)(lightmap)
    api("ExecuteFilter", None, ptr)(lightmap)
    message = string()
    code = api("GetDeviceError", c.c_int, ptr, c.POINTER(string))(device, c.byref(message))
    error = message.value
    if code:
        raise RuntimeError(f"OpenImageDenoise: {error!r}")
    api("ReleaseFilter", None, ptr)(lightmap)
    api("ReleaseDevice", None, ptr)(device)
    return rgb
