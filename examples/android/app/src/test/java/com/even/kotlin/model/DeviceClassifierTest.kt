package com.even.kotlin.model

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class DeviceClassifierTest {
    @Test
    fun classifiesG2NamesAndSides() {
        val (f1, s1) = DeviceClassifier.classify("Even G2_XX_R_123456")
        assertEquals(DeviceFamily.G2, f1)
        assertEquals(Side.RIGHT, s1)
        val (f2, s2) = DeviceClassifier.classify("Even G2_XX_L_123456")
        assertEquals(DeviceFamily.G2, f2)
        assertEquals(Side.LEFT, s2)
        val (f3, s3) = DeviceClassifier.classify("Even_G2_L_Debug")
        assertEquals(DeviceFamily.G2, f3)
        assertEquals(Side.LEFT, s3)
        assertEquals("Even G2_XX_R_123456", DeviceClassifier.counterpartName("Even G2_XX_L_123456", Side.LEFT))
    }

    @Test
    fun classifiesRingAndIgnoresG1() {
        val (f3, _) = DeviceClassifier.classify("EVEN R1")
        assertEquals(DeviceFamily.R1, f3)
        val (f4, s4) = DeviceClassifier.classify("Even G2_XX_L_123456")
        assertEquals("Even G2_XX_R_123456", DeviceClassifier.counterpartName("Even G2_XX_L_123456", s4))
        assertNull(DeviceClassifier.counterpartName("EVEN R1", null))
        // G1 support is intentionally excluded.
        assertEquals(DeviceFamily.UNKNOWN, DeviceClassifier.classify("Even G1_12_R_ABC123").first)
        assertEquals(DeviceFamily.UNKNOWN, DeviceClassifier.classify("S100_L_XYZ").first)
    }

    @Test
    fun pairKeyMatchesLeftAndRight() {
        assertEquals(
            DeviceClassifier.pairKey("Even G2_XX_L_123456"),
            DeviceClassifier.pairKey("Even G2_XX_R_123456")
        )
    }
}
