package app.milewage.data.update

import app.milewage.core.update.AvailableUpdate
import app.milewage.core.update.ReleaseSource
import app.milewage.data.net.HttpClients
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import okhttp3.OkHttpClient
import okio.Buffer
import org.junit.After
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class OkHttpAppUpdaterTest {
    @get:Rule val temp = TemporaryFolder()

    private val server = MockWebServer()
    private val github = MockWebServer()
    private val evil = MockWebServer()

    @Before
    fun start() {
        server.start()
        github.start()
        evil.start()
    }

    @After
    fun stop() {
        server.close()
        github.close()
        evil.close()
    }

    private fun updater(
        anyHttp: Boolean = true,
        githubHostSuffixes: Set<String> = setOf("localhost", "127.0.0.1"),
    ): OkHttpAppUpdater {
        val ghBase = github.url("/").toString()
        return OkHttpAppUpdater(
            serverClient = HttpClients.create(anyHttp),
            cacheDir = temp.root,
            anyHttp = anyHttp,
            githubApiUrl = "${ghBase}repos/raiz-toff/Milewage/releases/latest",
            githubSitePrefix = "${ghBase}raiz-toff/Milewage/",
            githubDownloadPrefix = "${ghBase}raiz-toff/Milewage/releases/download/",
            githubAssetHostSuffixes = githubHostSuffixes,
            githubClient = OkHttpClient.Builder().followRedirects(false).followSslRedirects(false).build(),
        )
    }

    private fun githubReleaseJson(
        tag: String = "v0.4.0",
        htmlUrl: String = "${github.url("/")}raiz-toff/Milewage/releases/tag/$tag",
        downloadUrl: String = "${github.url("/")}raiz-toff/Milewage/releases/download/$tag/milewage-${tag.removePrefix("v")}.apk",
        assetName: String = "milewage-${tag.removePrefix("v")}.apk",
        size: Long = 100L,
    ) = """
        {
          "tag_name": "$tag",
          "html_url": "$htmlUrl",
          "assets": [
            {
              "name": "SHA256SUMS",
              "content_type": "text/plain",
              "size": 100,
              "browser_download_url": "${github.url("/")}raiz-toff/Milewage/releases/download/$tag/SHA256SUMS"
            },
            {
              "name": "$assetName",
              "content_type": "application/vnd.android.package-archive",
              "size": $size,
              "browser_download_url": "$downloadUrl"
            }
          ]
        }
    """.trimIndent()

    @Test
    fun `check prefers paired server when both offer same newest version`() = runBlocking {
        server.enqueue(
            MockResponse.Builder()
                .code(200)
                .body("""{"apk":{"version":"0.4.0","size_bytes":12345,"updated_at":1000}}""")
                .build(),
        )
        github.enqueue(
            MockResponse.Builder()
                .code(200)
                .body(githubReleaseJson(tag = "v0.4.0", size = 12345))
                .build(),
        )

        val result = updater().check("0.3.1", server.url("/").toString())
        val avail = assertIs<RemoteCheckOutcome.Available>(result)
        assertEquals(ReleaseSource.SERVER, avail.update.source)
        assertEquals("0.4.0", avail.update.version)
        assertEquals(12345L, avail.update.sizeBytes)
        assertTrue(avail.update.downloadUrl.endsWith("/api/v1/app/android.apk"))

        val ghReq = github.takeRequest()
        assertEquals("application/vnd.github+json", ghReq.headers["Accept"])
        assertEquals("milewage-android", ghReq.headers["User-Agent"])
        assertNull(ghReq.headers["Authorization"])
        assertNull(ghReq.headers["Cookie"])
    }

    @Test
    fun `check falls back to GitHub when paired server fails or is older`() = runBlocking {
        server.enqueue(MockResponse.Builder().code(500).body("boom").build())
        github.enqueue(MockResponse.Builder().code(200).body(githubReleaseJson(tag = "v0.5.0", size = 5000)).build())

        val result = updater().check("0.3.1", server.url("/").toString())
        val avail = assertIs<RemoteCheckOutcome.Available>(result)
        assertEquals(ReleaseSource.GITHUB, avail.update.source)
        assertEquals("0.5.0", avail.update.version)
        assertEquals(5000L, avail.update.sizeBytes)
    }

    @Test
    fun `check returns UpToDate when GitHub matches current version even if server fails`(): Unit = runBlocking {
        server.enqueue(MockResponse.Builder().code(404).build())
        github.enqueue(MockResponse.Builder().code(200).body(githubReleaseJson(tag = "v0.4.0")).build())

        val result = updater().check("0.4.0", server.url("/").toString())
        assertIs<RemoteCheckOutcome.UpToDate>(result)
    }

    @Test
    fun `check rejects GitHub release with unexpected html_url or download host`(): Unit = runBlocking {
        github.enqueue(
            MockResponse.Builder()
                .code(200)
                .body(githubReleaseJson(htmlUrl = "${evil.url("/")}raiz-toff/Milewage/releases/tag/v0.5.0"))
                .build(),
        )
        assertIs<RemoteCheckOutcome.Failed>(updater().check("0.3.1", null))

        github.enqueue(
            MockResponse.Builder()
                .code(200)
                .body(githubReleaseJson(downloadUrl = "${evil.url("/")}evil.apk"))
                .build(),
        )
        assertIs<RemoteCheckOutcome.Failed>(updater().check("0.3.1", null))
    }

    @Test
    fun `downloadApk streams bytes, reports progress, clears stale files and renames atomically`() = runBlocking {
        val updatesDir = temp.newFolder("updates")
        val staleApk = updatesDir.resolve("milewage-0.2.0.apk").apply { writeText("old") }
        val stalePart = updatesDir.resolve("milewage-0.3.0.apk.part").apply { writeText("half") }

        val payload = ByteArray(150_000) { (it % 251).toByte() }
        val body = Buffer().write(payload)
        github.enqueue(
            MockResponse.Builder()
                .code(200)
                .addHeader("Content-Length", payload.size.toString())
                .body(body)
                .build(),
        )

        val update = AvailableUpdate(
            version = "0.4.0",
            downloadUrl = "${github.url("/")}raiz-toff/Milewage/releases/download/v0.4.0/milewage-0.4.0.apk",
            sizeBytes = payload.size.toLong(),
            notesUrl = null,
            source = ReleaseSource.GITHUB,
        )
        val progress = mutableListOf<Pair<Long, Long?>>()
        val outcome = updater().downloadApk(update) { done, total -> progress += done to total }

        val ready = assertIs<ApkDownloadOutcome.Ready>(outcome)
        assertFalse(staleApk.exists())
        assertFalse(stalePart.exists())
        assertEquals("milewage-0.4.0.apk", ready.file.name)
        assertContentEquals(payload, ready.file.readBytes())
        assertTrue(progress.isNotEmpty())
        assertEquals(payload.size.toLong(), progress.last().first)
    }

    @Test
    fun `downloadApk rejects size mismatch and deletes partial file`() = runBlocking {
        val payload = "tiny".toByteArray()
        github.enqueue(
            MockResponse.Builder()
                .code(200)
                .body(Buffer().write(payload))
                .build(),
        )
        val update = AvailableUpdate(
            version = "0.4.0",
            downloadUrl = "${github.url("/")}raiz-toff/Milewage/releases/download/v0.4.0/milewage-0.4.0.apk",
            sizeBytes = 999L,
            notesUrl = null,
            source = ReleaseSource.GITHUB,
        )
        val outcome = updater().downloadApk(update) { _, _ -> }
        assertEquals(UpdateTransferError.SIZE_MISMATCH, assertIs<ApkDownloadOutcome.Failed>(outcome).error)
        assertTrue(temp.root.resolve("updates").listFiles().orEmpty().isEmpty())
    }

    @Test
    fun `downloadApk rejects unexpected host and redirects to foreign host`() = runBlocking {
        val badHost = AvailableUpdate(
            version = "0.4.0",
            downloadUrl = "${evil.url("/")}milewage-0.4.0.apk",
            sizeBytes = 4L,
            notesUrl = null,
            source = ReleaseSource.GITHUB,
        )
        assertEquals(
            UpdateTransferError.UNSUPPORTED_HOST,
            assertIs<ApkDownloadOutcome.Failed>(updater().downloadApk(badHost) { _, _ -> }).error,
        )

        github.enqueue(
            MockResponse.Builder()
                .code(302)
                .addHeader("Location", "https://attacker.example/evil.apk")
                .build(),
        )
        val redirectUpdate = AvailableUpdate(
            version = "0.4.0",
            downloadUrl = "${github.url("/")}raiz-toff/Milewage/releases/download/v0.4.0/milewage-0.4.0.apk",
            sizeBytes = 4L,
            notesUrl = null,
            source = ReleaseSource.GITHUB,
        )
        assertEquals(
            UpdateTransferError.UNSUPPORTED_HOST,
            assertIs<ApkDownloadOutcome.Failed>(updater().downloadApk(redirectUpdate) { _, _ -> }).error,
        )
    }

    @Test
    fun `downloadApk cleans up partial file when cancelled`() = runBlocking {
        val payload = ByteArray(128 * 1024) { 1 }
        github.enqueue(
            MockResponse.Builder()
                .code(200)
                .body(Buffer().write(payload))
                .build(),
        )
        val update = AvailableUpdate(
            version = "0.4.0",
            downloadUrl = "${github.url("/")}raiz-toff/Milewage/releases/download/v0.4.0/milewage-0.4.0.apk",
            sizeBytes = payload.size.toLong(),
            notesUrl = null,
            source = ReleaseSource.GITHUB,
        )
        assertFailsWith<CancellationException> {
            updater().downloadApk(update) { _, _ -> throw CancellationException("cancelled by driver") }
        }
        assertTrue(temp.root.resolve("updates").listFiles().orEmpty().isEmpty())
    }
}
