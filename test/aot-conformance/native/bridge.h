#ifndef AIR_AOT_TEST_BRIDGE_H
#define AIR_AOT_TEST_BRIDGE_H

#include <stdint.h>

/* Fixture-only indexes, not an AIR ABI. Use from one test thread. */
enum air_aot_op {
  AIR_ADD,
  AIR_CHOOSE,
  AIR_FOLD_EMPTY,
  AIR_FOLD_FIVE,
  AIR_QUOTIENT,
  AIR_READ_CELL,
  AIR_WRITE_THEN_READ,
  AIR_WRITE_THEN_DIVIDE,
  AIR_OP_COUNT
};

enum air_aot_status { AIR_VALUE, AIR_TRAP, AIR_NATIVE_ERROR };

void air_aot_test_init(void);
void air_aot_test_shutdown(void);
enum air_aot_status air_aot_test_call(uint32_t op, uint32_t argc,
                                     const int32_t args[3], int32_t *out);

#endif
