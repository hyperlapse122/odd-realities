package com.even.kotlin.protocol

/**
 * EvenHub image packing: 4-bpp indexed BMP with the fixed 16-step grayscale
 * palette, tiled into 288x144 tiles (2x2 grid for the 576x288 lens) and split
 * into <=4KB fragments for Cmd=3 ImageRawDataUpdate.
 *
 * Format and tiling follow g2-kit-unofficial/ble/image.ts (capture-tested).
 */
data class EvenHubImageTile(
    val id: String,
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
    val bmp: ByteArray
)

data class EvenHubImageFragment(
    val tileId: String,
    val index: Int,
    val offset: Int,
    val data: ByteArray,
    val isLast: Boolean
)

object EvenHubImage {
    const val LENS_WIDTH = 576
    const val LENS_HEIGHT = 288
    const val TILE_WIDTH = 288
    const val TILE_HEIGHT = 144
    const val MAX_FRAGMENT_SIZE = 4096
    const val SAFE_FRAGMENT_SIZE = 4096

    private val GRAY16_PALETTE: ByteArray = ByteArray(16 * 4).also { pal ->
        for (i in 0 until 16) {
            val v = (i * 17).toByte()
            pal[i * 4] = v
            pal[i * 4 + 1] = v
            pal[i * 4 + 2] = v
            pal[i * 4 + 3] = 0
        }
    }

    /**
     * Builds a 4-bpp indexed BMP with the EvenHub grayscale palette.
     * [pixel] returns a 4-bit index (0=black/transparent, 15=white).
     */
    fun buildBmp(width: Int, height: Int, pixel: (Int, Int) -> Int): ByteArray {
        require(width > 0 && height > 0) { "invalid image size ${width}x${height}" }
        val bytesPerRow = (width + 1) / 2
        val rowStride = (bytesPerRow + 3) and 3.inv()
        val pixelDataSize = rowStride * height
        val fileHeaderSize = 14
        val dibHeaderSize = 40
        val paletteSize = GRAY16_PALETTE.size
        val pixelOffset = fileHeaderSize + dibHeaderSize + paletteSize
        val fileSize = pixelOffset + pixelDataSize
        val buf = ByteArray(fileSize)
        fun put16(off: Int, v: Int) {
            buf[off] = (v and 0xFF).toByte()
            buf[off + 1] = ((v ushr 8) and 0xFF).toByte()
        }
        fun put32(off: Int, v: Int) {
            buf[off] = (v and 0xFF).toByte()
            buf[off + 1] = ((v ushr 8) and 0xFF).toByte()
            buf[off + 2] = ((v ushr 16) and 0xFF).toByte()
            buf[off + 3] = ((v ushr 24) and 0xFF).toByte()
        }
        buf[0] = 0x42 // 'B'
        buf[1] = 0x4D // 'M'
        put32(2, fileSize)
        put16(6, 0)
        put16(8, 0)
        put32(10, pixelOffset)
        put32(14, dibHeaderSize)
        put32(18, width)
        put32(22, height)
        put16(26, 1) // planes
        put16(28, 4) // bpp
        put32(30, 0) // BI_RGB
        put32(34, pixelDataSize)
        put32(38, 0)
        put32(42, 0)
        put32(46, 16) // colorsUsed
        put32(50, 0)
        System.arraycopy(GRAY16_PALETTE, 0, buf, fileHeaderSize + dibHeaderSize, paletteSize)
        for (bmpRow in 0 until height) {
            val srcY = height - 1 - bmpRow
            val rowOffset = pixelOffset + bmpRow * rowStride
            var x = 0
            while (x < width) {
                val hi = pixel(x, srcY) and 0x0F
                val lo = if (x + 1 < width) pixel(x + 1, srcY) and 0x0F else 0
                buf[rowOffset + (x shr 1)] = ((hi shl 4) or lo).toByte()
                x += 2
            }
        }
        return buf
    }

    private fun lumaIndex(argb: Int): Int {
        val a = (argb ushr 24) and 0xFF
        if (a == 0) return 0
        val r = (argb ushr 16) and 0xFF
        val g = (argb ushr 8) and 0xFF
        val b = argb and 0xFF
        val luma = Math.round(0.299 * r + 0.587 * g + 0.114 * b).toInt()
        return (luma shr 4).coerceIn(0, 15)
    }

    /** Converts top-down ARGB pixels (e.g. Bitmap.getPixels) into full-lens 2x2 tiles. */
    fun argbToTiles(pixels: IntArray, srcWidth: Int, srcHeight: Int): List<EvenHubImageTile> =
        argbToTiles(pixels, srcWidth, srcHeight, LENS_WIDTH, LENS_HEIGHT, TILE_WIDTH, TILE_HEIGHT, 0, 0, 2, 2)

    /**
     * Flexible layout for pages with a nav strip: e.g. lens area 576x256 below a
     * 32px title strip at originY=32, 2x2 tiles of 288x128.
     */
    fun argbToTiles(
        pixels: IntArray, srcWidth: Int, srcHeight: Int,
        lensWidth: Int, lensHeight: Int,
        tileWidth: Int, tileHeight: Int,
        originX: Int = 0, originY: Int = 0,
        cols: Int = (lensWidth + tileWidth - 1) / tileWidth,
        rows: Int = (lensHeight + tileHeight - 1) / tileHeight
    ): List<EvenHubImageTile> {
        require(srcWidth > 0 && srcHeight > 0) { "invalid source size" }
        require(pixels.size >= srcWidth * srcHeight) { "pixel buffer too small" }
        require(tileWidth in 20..288 && tileHeight in 20..144) { "tile size out of G2 limits: ${tileWidth}x$tileHeight" }
        val tiles = ArrayList<EvenHubImageTile>(cols * rows)
        for (ty in 0 until rows) {
            for (tx in 0 until cols) {
                val tileX = originX + tx * tileWidth
                val tileY = originY + ty * tileHeight
                val bmp = buildBmp(tileWidth, tileHeight) { lx, ly ->
                    val dx = tileX + lx
                    val dy = tileY + ly
                    val sx = minOf(srcWidth - 1, ((dx - originX).coerceAtLeast(0)) * srcWidth / lensWidth)
                    val sy = minOf(srcHeight - 1, ((dy - originY).coerceAtLeast(0)) * srcHeight / lensHeight)
                    lumaIndex(pixels[sy * srcWidth + sx])
                }
                tiles.add(
                    EvenHubImageTile(
                        id = "t$tx-$ty",
                        x = tileX, y = tileY,
                        width = tileWidth, height = tileHeight,
                        bmp = bmp
                    )
                )
            }
        }
        return tiles
    }

    /** Full-lens 2x2 layout for pages with a 32px nav text strip: 576x256 area, 288x128 tiles. */
    fun argbToPageTiles(pixels: IntArray, srcWidth: Int, srcHeight: Int): List<EvenHubImageTile> =
        argbToTiles(pixels, srcWidth, srcHeight, 576, 256, 288, 128, 0, 32, 2, 2)

    fun samplePixels(width: Int, height: Int): IntArray {
        val pixels = IntArray(width * height)
        for (y in 0 until height) {
            for (x in 0 until width) {
                val border = x < 6 || y < 6 || x >= width - 6 || y >= height - 6
                val cross = kotlin.math.abs(x - width / 2) < 4 || kotlin.math.abs(y - height / 2) < 4
                val v = when {
                    border || cross -> 255
                    (x / 24 + y / 24) % 2 == 0 -> 24
                    else -> 0
                }
                pixels[y * width + x] = (0xFF shl 24) or (v shl 16) or (v shl 8) or v
            }
        }
        return pixels
    }

    fun planFragments(tileId: String, bmp: ByteArray, maxSize: Int = SAFE_FRAGMENT_SIZE): List<EvenHubImageFragment> {
        require(maxSize > 0) { "maxSize must be > 0" }
        if (bmp.isEmpty()) return listOf(EvenHubImageFragment(tileId, 0, 0, ByteArray(0), true))
        val count = maxOf(1, (bmp.size + maxSize - 1) / maxSize)
        val out = ArrayList<EvenHubImageFragment>(count)
        for (i in 0 until count) {
            val start = i * maxSize
            val end = minOf(start + maxSize, bmp.size)
            out.add(
                EvenHubImageFragment(
                    tileId = tileId,
                    index = i,
                    offset = start,
                    data = bmp.copyOfRange(start, end),
                    isLast = i == count - 1
                )
            )
        }
        return out
    }

    /** Simple test pattern (gradient + border + center cross) for hardware smoke tests. */
    fun sampleTiles(): List<EvenHubImageTile> =
        argbToTiles(samplePixels(LENS_WIDTH, LENS_HEIGHT), LENS_WIDTH, LENS_HEIGHT)
}
