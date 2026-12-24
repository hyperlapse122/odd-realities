package com.even.kotlin.protocol

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class EvenHubImageTest {
    @Test
    fun builds4bppBmpWithFixedHeaderAndPalette() {
        val bmp = EvenHubImage.buildBmp(4, 2) { x, y -> if (x == 0 && y == 0) 15 else 0 }
        assertEquals(0x42, bmp[0].toInt() and 0xFF)
        assertEquals(0x4D, bmp[1].toInt() and 0xFF)
        val fileSize = (bmp[2].toInt() and 0xFF) or ((bmp[3].toInt() and 0xFF) shl 8) or
            ((bmp[4].toInt() and 0xFF) shl 16) or ((bmp[5].toInt() and 0xFF) shl 24)
        assertEquals(bmp.size, fileSize)
        // 4px width => 2 bytes/row, stride padded to 4 => 2 rows * 4 = 8 bytes pixel data
        assertEquals(14 + 40 + 64 + 8, bmp.size)
        // bottom-up: row for y=0 is stored last; pixel x=0 high nibble = 15
        assertEquals(0xF0, bmp[118 + 4].toInt() and 0xFF)
    }

    @Test
    fun splitsLensIntoTilesAndFragments() {
        val tiles = EvenHubImage.argbToTiles(IntArray(16 * 8) { -1 }, 16, 8)
        assertEquals(4, tiles.size)
        assertEquals(listOf("t0-0", "t1-0", "t0-1", "t1-1"), tiles.map { it.id })
        assertEquals(288, tiles[0].width)
        assertEquals(144, tiles[0].height)
        assertEquals(EvenHubImage.buildBmp(288, 144) { _, _ -> 15 }.size, tiles[0].bmp.size)
        assertTrue(tiles.all { tile -> EvenHubImage.planFragments(tile.id, tile.bmp, 4096).size == 6 })

        val fragments = EvenHubImage.planFragments("t0-0", ByteArray(9000), maxSize = 3800)
        assertEquals(listOf(3800, 3800, 1400), fragments.map { it.data.size })
        assertEquals(listOf(0, 3800, 7600), fragments.map { it.offset })
        assertTrue(fragments.last().isLast)
        assertTrue(fragments.dropLast(1).none { it.isLast })
    }
}
