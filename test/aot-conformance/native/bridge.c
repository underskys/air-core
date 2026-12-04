#include "bridge.h"
#include "scalar.h"
#include "state.h"
#include "wasm-rt-exceptions.h"
#include "wasm-rt-impl.h"

#include <stdlib.h>
#include <string.h>

#if WASM_RT_USE_MMAP || !WASM_RT_MEMCHECK_BOUNDS_CHECK || WASM_RT_INSTALL_SIGNAL_HANDLER
#error "The test bridge requires explicit bounds checks and no runtime signal handler"
#endif

static int active;
static int poisoned;

void air_aot_test_init(void) {
  if (active) return;
  wasm_rt_init();
  active = 1;
}

void air_aot_test_shutdown(void) {
  if (!active || poisoned) return;
  wasm_rt_free();
  active = 0;
}

union instance {
  w2c_scalar scalar;
  w2c_state state;
};

enum air_aot_status air_aot_test_call(uint32_t op, uint32_t argc,
                                     const int32_t args[3], int32_t *out) {
  static const uint32_t arity[AIR_OP_COUNT] = {2, 3, 1, 1, 2, 0, 1, 2};
  if (!active || poisoned || !args || !out || op >= AIR_OP_COUNT || argc != arity[op]) {
    return AIR_NATIVE_ERROR;
  }

  /* Keep mutated instance storage off the setjmp frame. */
  union instance *storage = calloc(1, sizeof(*storage));
  if (!storage) return AIR_NATIVE_ERROR;
  const int scalar = op < AIR_READ_CELL;
  WASM_RT_UNWIND_TARGET *previous = wasm_rt_get_unwind_target();
  volatile int initialized = 0;
  const int trap = wasm_rt_impl_try();
  if (trap != WASM_RT_TRAP_NONE) {
    wasm_rt_set_unwind_target(previous);
    if (initialized) {
      if (scalar) wasm2c_scalar_free(&storage->scalar);
      else wasm2c_state_free(&storage->state);
    }
    free(storage);
    if (initialized && (trap == WASM_RT_TRAP_INT_OVERFLOW || trap == WASM_RT_TRAP_DIV_BY_ZERO)) {
      return AIR_TRAP;
    }
    poisoned = 1;
    return AIR_NATIVE_ERROR;
  }

  if (scalar) wasm2c_scalar_instantiate(&storage->scalar);
  else wasm2c_state_instantiate(&storage->state);
  initialized = 1;
  const uint32_t a = (uint32_t)args[0], b = (uint32_t)args[1], c = (uint32_t)args[2];
  uint32_t result = 0;
  switch (op) {
    case AIR_ADD: result = w2c_scalar_add(&storage->scalar, a, b); break;
    case AIR_CHOOSE: result = w2c_scalar_choose(&storage->scalar, a, b, c); break;
    case AIR_FOLD_EMPTY: result = w2c_scalar_fold_empty(&storage->scalar, a); break;
    case AIR_FOLD_FIVE: result = w2c_scalar_fold_five(&storage->scalar, a); break;
    case AIR_QUOTIENT: result = w2c_scalar_quotient(&storage->scalar, a, b); break;
    case AIR_READ_CELL: result = w2c_state_read_cell(&storage->state); break;
    case AIR_WRITE_THEN_READ: result = w2c_state_write_then_read(&storage->state, a); break;
    case AIR_WRITE_THEN_DIVIDE: result = w2c_state_write_then_divide(&storage->state, a, b); break;
  }
  wasm_rt_set_unwind_target(previous);
  if (scalar) wasm2c_scalar_free(&storage->scalar);
  else wasm2c_state_free(&storage->state);
  free(storage);
  memcpy(out, &result, sizeof(result));
  return AIR_VALUE;
}
