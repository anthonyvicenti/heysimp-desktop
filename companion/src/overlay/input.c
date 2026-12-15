// On X11, setShape clips the painted caption too. Set only the input region.
// The window id comes from the main process, never from a web page or module.
#include <node_api.h>
#include <stdlib.h>
#include <string.h>
#include <xcb/xcb.h>

// libxcb-shape's stable ABI. Some Linux distributions ship only its runtime.
extern xcb_void_cookie_t xcb_shape_rectangles_checked(
    xcb_connection_t *, uint8_t, uint8_t, uint8_t, xcb_window_t, int16_t,
    int16_t, uint32_t, const xcb_rectangle_t *);

static napi_value shape(napi_env env, napi_callback_info info) {
  napi_value args[2], result;
  size_t n = 2, bytes = 0;
  uint32_t id;
  void *data;
  bool buffer = false;
  xcb_rectangle_t rectangles[16];
  napi_get_boolean(env, false, &result);
  if (napi_get_cb_info(env, info, &n, args, NULL, NULL) != napi_ok || n != 2 ||
      napi_get_value_uint32(env, args[0], &id) != napi_ok || !id ||
      napi_is_buffer(env, args[1], &buffer) != napi_ok || !buffer ||
      napi_get_buffer_info(env, args[1], &data, &bytes) != napi_ok || !data ||
      !bytes || bytes > sizeof rectangles || bytes % sizeof rectangles[0]) return result;
  memcpy(rectangles, data, bytes);
  xcb_connection_t *conn = xcb_connect(NULL, NULL);
  if (!conn) return result;
  if (!xcb_connection_has_error(conn)) {
    // Set, Input, Unsorted. Neither the visible bounds nor the clip region changes.
    xcb_void_cookie_t cookie = xcb_shape_rectangles_checked(
        conn, 0, 2, 0, id, 0, 0, bytes / sizeof rectangles[0], rectangles);
    xcb_generic_error_t *error = xcb_request_check(conn, cookie);
    if (!error && !xcb_connection_has_error(conn)) napi_get_boolean(env, true, &result);
    free(error);
  }
  xcb_disconnect(conn);
  return result;
}

NAPI_MODULE_INIT() {
  napi_value fn;
  if (napi_create_function(env, "shape", NAPI_AUTO_LENGTH, shape, NULL, &fn) != napi_ok) return NULL;
  return fn;
}
