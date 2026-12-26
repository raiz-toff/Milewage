package app.milewage.core.update

/** Where an offered Android APK update comes from. */
enum class ReleaseSource {
    SERVER,
    GITHUB,
}

/** One newer Android release that can be downloaded and installed. */
data class AvailableUpdate(
    val version: String,
    val downloadUrl: String,
    val sizeBytes: Long?,
    val notesUrl: String?,
    val source: ReleaseSource,
)

/** Parsed semantic version (SemVer 2.0), matching `apps/server/src/updates.ts`. */
data class ParsedVersion(
    val major: Long,
    val minor: Long,
    val patch: Long,
    val pre: List<String>,
) {
    /** Canonical version text without any leading `v` or surrounding whitespace. */
    val normalized: String
        get() = buildString {
            append(major).append('.').append(minor).append('.').append(patch)
            if (pre.isNotEmpty()) append('-').append(pre.joinToString("."))
        }
}

private val SEMVER = Regex(
    """^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$""",
)
private val NUMERIC = Regex("""^\d+$""")

/**
 * Parses a semantic version with an optional leading `v`; returns null when [text] is not one.
 * Matches `parseVersion` in `apps/server/src/updates.ts`.
 */
fun parseVersion(text: String): ParsedVersion? {
    val m = SEMVER.matchEntire(text.trim()) ?: return null
    val major = m.groupValues[1].toLongOrNull() ?: return null
    val minor = m.groupValues[2].toLongOrNull() ?: return null
    val patch = m.groupValues[3].toLongOrNull() ?: return null
    val preText = m.groupValues[4]
    val pre = if (preText.isEmpty()) emptyList() else preText.split('.')
    return ParsedVersion(major, minor, patch, pre)
}

private fun compareNumericIdentifier(a: String, b: String): Int {
    val x = a.trimStart('0').ifEmpty { "0" }
    val y = b.trimStart('0').ifEmpty { "0" }
    if (x.length != y.length) return if (x.length < y.length) -1 else 1
    return x.compareTo(y).coerceIn(-1, 1)
}

/** SemVer 2.0 section 11 pre-release precedence; build metadata (`+...`) does not count. */
private fun comparePre(a: List<String>, b: List<String>): Int {
    if (a.isEmpty() && b.isEmpty()) return 0
    if (a.isEmpty()) return 1
    if (b.isEmpty()) return -1
    val n = maxOf(a.size, b.size)
    for (i in 0 until n) {
        val x = a.getOrNull(i) ?: return -1
        val y = b.getOrNull(i) ?: return 1
        if (x == y) continue
        val xn = NUMERIC.matches(x)
        val yn = NUMERIC.matches(y)
        if (xn && yn) return compareNumericIdentifier(x, y)
        if (xn != yn) return if (xn) -1 else 1 // numbers sort before words
        return if (x < y) -1 else 1
    }
    return 0
}

/**
 * Returns -1, 0, or 1 like a sort comparator, or null when either side is not a semantic version.
 * Matches `compareVersions` in `apps/server/src/updates.ts`.
 */
fun compareVersions(a: String, b: String): Int? {
    val x = parseVersion(a) ?: return null
    val y = parseVersion(b) ?: return null
    if (x.major != y.major) return if (x.major < y.major) -1 else 1
    if (x.minor != y.minor) return if (x.minor < y.minor) -1 else 1
    if (x.patch != y.patch) return if (x.patch < y.patch) -1 else 1
    return comparePre(x.pre, y.pre)
}

/**
 * Chooses the newest valid release strictly newer than [currentVersion]. When both sources offer
 * the exact same newest version, [ReleaseSource.SERVER] wins.
 */
fun pickNewestUpdate(
    currentVersion: String,
    serverCandidate: AvailableUpdate?,
    githubCandidate: AvailableUpdate?,
): AvailableUpdate? {
    val server = serverCandidate?.takeIf { compareVersions(it.version, currentVersion) == 1 }
    val github = githubCandidate?.takeIf { compareVersions(it.version, currentVersion) == 1 }
    return when {
        server == null -> github
        github == null -> server
        else -> {
            val cmp = compareVersions(server.version, github.version) ?: return null
            if (cmp >= 0) server else github
        }
    }
}
