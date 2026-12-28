cmake_minimum_required(VERSION 3.22.1)

project(even_lc3 C)

set(LC3_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../../cpp/liblc3")
set(LC3_SOURCES
  "${LC3_DIR}/attdet.c"
  "${LC3_DIR}/bits.c"
  "${LC3_DIR}/bwdet.c"
  "${LC3_DIR}/energy.c"
  "${LC3_DIR}/lc3.c"
  "${LC3_DIR}/ltpf.c"
  "${LC3_DIR}/mdct.c"
  "${LC3_DIR}/plc.c"
  "${LC3_DIR}/sns.c"
  "${LC3_DIR}/spec.c"
  "${LC3_DIR}/tables.c"
  "${LC3_DIR}/tns.c"
)

add_library(even_lc3 SHARED
  ${LC3_SOURCES}
  "${CMAKE_CURRENT_LIST_DIR}/../../../../cpp/even_lc3.c"
  "${CMAKE_CURRENT_LIST_DIR}/even_lc3_jni.c"
)

target_include_directories(even_lc3 PRIVATE
  "${CMAKE_CURRENT_LIST_DIR}/../../../../cpp"
  "${LC3_DIR}"
)

target_compile_options(even_lc3 PRIVATE -ffp-contract=off -U__ARM_NEON)
target_link_libraries(even_lc3 m)
