package com.even.kotlin.gomore

import com.even.kotlin.model.R1HealthFrameUi
import java.io.File

/**
 * Persistent RAW R1 v2 health/sport frame log (tab-separated, no API).
 * Each line: epochMs, moduleWire, cmdWire, subWire, status, metric, time,
 * summary (tabs/newlines replaced), values k=v entry list, full payload hex.
 */
class GoMoreRawStore(private val dir: File) {
    companion object {
        const val MAX_LINES = 2000
    }
    private val file = File(dir, "go_more_raw.tsv")
    private val exportFile = File(dir, "go_more_raw_export.tsv")
    private val lock = Any()
    @Volatile private var cachedCount: Int? = null

    val path: String get() = file.absolutePath

    fun append(frame: R1HealthFrameUi): Boolean = synchronized(lock) {
        try {
            dir.mkdirs()
            val previous = cachedCount ?: countLines()
            file.appendText(format(frame) + "\n", Charsets.UTF_8)
            cachedCount = previous + 1
            if (previous + 1 > MAX_LINES) trim()
            true
        } catch (_: Exception) {
            false
        }
    }

    fun load(limit: Int = 200): List<R1HealthFrameUi> = synchronized(lock) {
        if (!file.exists()) return emptyList()
        val lines = try {
            file.readLines(Charsets.UTF_8)
        } catch (_: Exception) {
            return emptyList()
        }
        val parsed = lines.mapNotNull { parse(it) }
        cachedCount = parsed.size
        parsed.takeLast(limit)
    }

    /** Cached count; never locks or reads disk (call load() on IO to populate). */
    fun count(): Int = cachedCount ?: 0

    private fun countLines(): Int = try {
        if (file.exists()) file.readLines(Charsets.UTF_8).count { parse(it) != null } else 0
    } catch (_: Exception) { 0 }

    fun export(): File? = synchronized(lock) {
        if (!file.exists()) return null
        return try {
            val valid = file.readLines(Charsets.UTF_8).filter { parse(it) != null }
            if (valid.isEmpty()) return null
            dir.mkdirs()
            exportFile.writeText(
                "# GoMore local RAW export (no API) — epochMs/module/cmd/sub/status/metric/time/summary/values/hex\n" +
                    valid.joinToString("\n") + "\n",
                Charsets.UTF_8
            )
            exportFile
        } catch (_: Exception) {
            null
        }
    }

    fun clear() = synchronized(lock) {
        try {
            if (file.exists()) file.delete()
            if (exportFile.exists()) exportFile.delete()
        } catch (_: Exception) {
        }
        cachedCount = 0
        Unit
    }

    private fun format(f: R1HealthFrameUi): String {
        val cleanSummary = f.summary.replace('\t', ' ').replace('\n', ' ').replace('\r', ' ')
        val values = f.values.entries.joinToString(",") { "${it.key}=${it.value}" }
        return listOf(
            f.epochMs.toString(),
            f.moduleWire.toString(),
            f.cmdWire.toString(),
            f.subWire.toString(),
            f.status.toString(),
            f.metric.replace('\t', '_').replace('\n', ' ').replace('\r', ' '),
            f.time.replace('\t', '_').replace('\n', ' ').replace('\r', ' '),
            cleanSummary,
            values.replace('\t', ' ').replace('\n', ' ').replace('\r', ' '),
            f.hex.replace('\t', ' ').replace('\n', ' ').replace('\r', ' ')
        ).joinToString("\t")
    }

    private fun parse(line: String): R1HealthFrameUi? {
        if (line.isBlank() || line.startsWith("#")) return null
        val p = line.split('\t')
        if (p.size < 10) return null
        val epoch = p[0].toLongOrNull() ?: return null
        val values = p[8].split(',').mapNotNull { kv ->
            val i = kv.indexOf('=')
            if (i <= 0) null else kv.substring(0, i) to (kv.substring(i + 1).toIntOrNull() ?: return@mapNotNull null)
        }.toMap()
        return R1HealthFrameUi(
            time = p[6],
            metric = p[5],
            summary = p[7],
            hex = p[9],
            values = values,
            epochMs = epoch,
            moduleWire = p[1].toIntOrNull() ?: 0,
            cmdWire = p[2].toIntOrNull() ?: 0,
            subWire = p[3].toIntOrNull() ?: 0,
            status = p[4].toIntOrNull() ?: 0
        )
    }

    private fun trim(maxLines: Int = MAX_LINES) {
        try {
            if (!file.exists()) return
            val lines = file.readLines(Charsets.UTF_8)
            if (lines.size > maxLines) {
                val kept = lines.takeLast(maxLines)
                file.writeText(kept.joinToString("\n") + "\n", Charsets.UTF_8)
                cachedCount = kept.count { parse(it) != null }
            }
        } catch (_: Exception) {
        }
    }
}
