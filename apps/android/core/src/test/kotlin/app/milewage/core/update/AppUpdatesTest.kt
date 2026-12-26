package app.milewage.core.update

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class AppUpdatesTest {
    @Test
    fun `parseVersion handles leading v, whitespace, prerelease and build metadata`() {
        val plain = assertNotNull(parseVersion("1.2.3"))
        assertEquals(1L, plain.major)
        assertEquals(2L, plain.minor)
        assertEquals(3L, plain.patch)
        assertEquals(emptyList(), plain.pre)
        assertEquals("1.2.3", plain.normalized)

        val prefixed = assertNotNull(parseVersion("  v0.4.1-alpha.1+build.42  "))
        assertEquals(0L, prefixed.major)
        assertEquals(4L, prefixed.minor)
        assertEquals(1L, prefixed.patch)
        assertEquals(listOf("alpha", "1"), prefixed.pre)
        assertEquals("0.4.1-alpha.1", prefixed.normalized)
    }

    @Test
    fun `parseVersion rejects invalid versions`() {
        assertNull(parseVersion(""))
        assertNull(parseVersion("0.3"))
        assertNull(parseVersion("vv1.2.3"))
        assertNull(parseVersion("1.2.3-"))
        assertNull(parseVersion("1.2.3+"))
        assertNull(parseVersion("latest"))
        assertNull(parseVersion("1.2.3-alpha..1"))
    }

    @Test
    fun `compareVersions matches SemVer 2_0 precedence`() {
        assertEquals(0, compareVersions("v1.0.0", "1.0.0"))
        assertEquals(0, compareVersions("1.0.0+build.1", "1.0.0+build.2"))
        assertEquals(-1, compareVersions("0.3.1", "0.4.0"))
        assertEquals(1, compareVersions("0.10.0", "0.2.0"))
        assertEquals(-1, compareVersions("1.0.0-alpha", "1.0.0"))
        assertEquals(1, compareVersions("1.0.0", "1.0.0-rc.1"))

        val chain = listOf(
            "1.0.0-alpha",
            "1.0.0-alpha.1",
            "1.0.0-alpha.beta",
            "1.0.0-beta",
            "1.0.0-beta.2",
            "1.0.0-beta.11",
            "1.0.0-rc.1",
            "1.0.0",
            "1.0.1",
        )
        for (i in 0 until chain.lastIndex) {
            assertEquals(-1, compareVersions(chain[i], chain[i + 1]), "${chain[i]} < ${chain[i + 1]}")
            assertEquals(1, compareVersions(chain[i + 1], chain[i]), "${chain[i + 1]} > ${chain[i]}")
        }

        assertNull(compareVersions("bad", "1.0.0"))
        assertNull(compareVersions("1.0.0", "bad"))
    }

    @Test
    fun `compareVersions compares large numeric prerelease identifiers accurately`() {
        assertEquals(-1, compareVersions("1.0.0-alpha.2", "1.0.0-alpha.10"))
        assertEquals(0, compareVersions("1.0.0-alpha.01", "1.0.0-alpha.1"))
        assertEquals(-1, compareVersions("1.0.0-alpha.999999999999999999999", "1.0.0-alpha.1000000000000000000000"))
    }

    @Test
    fun `pickNewestUpdate ignores older or equal versions and prefers server on tie`() {
        val server030 = AvailableUpdate("0.3.0", "https://srv/api/v1/app/android.apk", 10, null, ReleaseSource.SERVER)
        val server040 = AvailableUpdate("0.4.0", "https://srv/api/v1/app/android.apk", 10, null, ReleaseSource.SERVER)
        val github040 = AvailableUpdate("0.4.0", "https://github.com/raiz-toff/Milewage/releases/download/v0.4.0/milewage-0.4.0.apk", 10, "https://github.com/raiz-toff/Milewage/releases/tag/v0.4.0", ReleaseSource.GITHUB)
        val github050 = AvailableUpdate("0.5.0", "https://github.com/raiz-toff/Milewage/releases/download/v0.5.0/milewage-0.5.0.apk", 12, "https://github.com/raiz-toff/Milewage/releases/tag/v0.5.0", ReleaseSource.GITHUB)

        assertNull(pickNewestUpdate("0.3.0", null, null))
        assertNull(pickNewestUpdate("0.3.0", server030, null))
        assertNull(pickNewestUpdate("0.4.0", server030, github040))

        assertEquals(server040, pickNewestUpdate("0.3.0", server040, github040))
        assertEquals(github050, pickNewestUpdate("0.3.0", server040, github050))
        assertEquals(github040, pickNewestUpdate("0.3.0", server030, github040))
        assertEquals(server040, pickNewestUpdate("0.3.0", server040, null))
    }

    @Test
    fun `pickNewestUpdate ignores malformed candidate versions`() {
        val bad = AvailableUpdate("not-a-version", "https://example/bad.apk", 10, null, ReleaseSource.SERVER)
        val good = AvailableUpdate("v0.4.0", "https://github.com/raiz-toff/Milewage/releases/download/v0.4.0/milewage-0.4.0.apk", 10, null, ReleaseSource.GITHUB)

        assertEquals(good, pickNewestUpdate("0.3.0", bad, good))
        assertNull(pickNewestUpdate("0.3.0", bad, null))
        assertNull(pickNewestUpdate("bad-current", good, null))
    }
}
