#include "bridge.h"

#include <stdio.h>
#include <string.h>

/* Private little-endian smoke protocol. No app or device uses it. */
static uint32_t read_u32(const unsigned char *p) {
  return (uint32_t)p[0] | ((uint32_t)p[1] << 8) |
         ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static void write_u32(unsigned char *p, uint32_t n) {
  for (unsigned i = 0; i < 4; i++) p[i] = (unsigned char)(n >> (8 * i));
}

int main(void) {
  unsigned char input[20], output[12];
  size_t size;
  air_aot_test_init();
  while ((size = fread(input, 1, sizeof(input), stdin)) != 0) {
    if (size != sizeof(input)) return 2;
    const uint32_t op = read_u32(input), count = read_u32(input + 4);
    int32_t args[3], result = 0;
    for (unsigned i = 0; i < 3; i++) {
      const uint32_t bits = read_u32(input + (2 + i) * 4);
      memcpy(&args[i], &bits, sizeof(bits));
    }
    const enum air_aot_status status = air_aot_test_call(op, count, args, &result);
    if (status == AIR_NATIVE_ERROR) return 3;
    write_u32(output, op);
    write_u32(output + 4, status);
    write_u32(output + 8, (uint32_t)result);
    if (fwrite(output, 1, sizeof(output), stdout) != sizeof(output)) return 4;
  }
  air_aot_test_shutdown();
  return ferror(stdin) || fflush(stdout) != 0 ? 4 : 0;
}
