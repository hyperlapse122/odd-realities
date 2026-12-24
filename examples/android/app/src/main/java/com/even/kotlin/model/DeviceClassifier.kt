package com.even.kotlin.model

object DeviceClassifier {
    private val g2Model = Regex("^(S2[0-9]|P1[01])[_-]")

    fun classify(rawName: String): Pair<DeviceFamily, Side?> {
        val name = rawName.trim()
        val upper = name.uppercase()
        val side = sideOf(name)
        val family = when {
            upper.contains("EVEN R1") || upper.contains("EVEN_R1") ||
                upper.startsWith("B210_") || upper.startsWith("DFUTARG") -> DeviceFamily.R1
            upper.contains("EVEN G2") || upper.contains("EVEN_G2") ||
                g2Model.containsMatchIn(upper) || (upper.contains("G2") && (side != null || upper.contains("G2_"))) -> DeviceFamily.G2
            else -> DeviceFamily.UNKNOWN
        }
        return family to side
    }

    fun sideOf(name: String): Side? {
        val upper = name.uppercase()
        return when {
            upper.contains("_L_") || upper.contains("_L-") || upper.contains("_LEFT_") ||
                upper.endsWith(" L") || upper.endsWith("_L") || upper.endsWith("-L") ||
                upper.contains("LEFT") -> Side.LEFT
            upper.contains("_R_") || upper.contains("_R-") || upper.contains("_RIGHT_") ||
                upper.endsWith(" R") || upper.endsWith("_R") || upper.endsWith("-R") ||
                upper.contains("RIGHT") -> Side.RIGHT
            else -> null
        }
    }

    fun pairKey(name: String): String {
        var s = name.trim()
        s = s.replace("_L_", "_?_").replace("_R_", "_?_")
        s = s.replace("_LEFT_", "_?_").replace("_RIGHT_", "_?_")
        s = Regex("\\s+[LR]$").replace(s, " ?")
        return s.uppercase()
    }

    fun counterpartName(name: String, side: Side?): String? {
        if (side == null) return null
        return when {
            side == Side.LEFT && name.contains("_L_") -> name.replaceFirst("_L_", "_R_")
            side == Side.RIGHT && name.contains("_R_") -> name.replaceFirst("_R_", "_L_")
            name.endsWith(" L") -> name.dropLast(2) + " R"
            name.endsWith(" R") -> name.dropLast(2) + " L"
            name.endsWith("_L") -> name.dropLast(2) + "_R"
            name.endsWith("_R") -> name.dropLast(2) + "_L"
            name.endsWith("-L") -> name.dropLast(2) + "-R"
            name.endsWith("-R") -> name.dropLast(2) + "-L"
            else -> null
        }
    }
}
