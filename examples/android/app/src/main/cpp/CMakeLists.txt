cmake_minimum_required(VERSION 3.22.1)
project(even_lc3 C)

set(LC3_DIR "${CMAKE_CURRENT_LIST_DIR}/../../../../../../apps/example-react-native/modules/even-lc3/cpp/liblc3")
add_library(even_lc3 SHARED
    even_lc3_jni.c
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
target_include_directories(even_lc3 PRIVATE "${LC3_DIR}")
target_link_libraries(even_lc3 m)
