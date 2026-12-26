package app.milewage.data.update

import app.milewage.core.net.HomeAddress
import app.milewage.core.update.AvailableUpdate
import app.milewage.core.update.ReleaseSource
import app.milewage.core.update.parseVersion
import app.milewage.core.update.pickNewestUpdate
import app.milewage.data.net.HttpClients
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import okhttp3.Call
import okhttp3.Callback
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.File
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Why an update check or APK download failed. */
enum class UpdateTransferError {
    CHECK_FAILED,
    DOWNLOAD_FAILED,
    TOO_LARGE,
    SIZE_MISMATCH,
    UNSUPPORTED_HOST,
}

sealed interface RemoteCheckOutcome {
    data object UpToDate : RemoteCheckOutcome

    data class Available(val update: AvailableUpdate) : RemoteCheckOutcome

    data class Failed(val error: UpdateTransferError) : RemoteCheckOutcome
}

sealed interface ApkDownloadOutcome {
    data class Ready(val file: File, val update: AvailableUpdate) : ApkDownloadOutcome

    data class Failed(val error: UpdateTransferError) : ApkDownloadOutcome
}

@Serializable
private data class ServerAppResponse(
    val apk: ServerApkInfo? = null,
)

@Serializable
private data class ServerApkInfo(
    val version: String? = null,
    @SerialName("size_bytes") val sizeBytes: Long? = null,
)

@Serializable
private data class GithubReleaseResponse(
    @SerialName("tag_name") val tagName: String? = null,
    @SerialName("html_url") val htmlUrl: String? = null,
    val assets: List<GithubAsset> = emptyList(),
)

@Serializable
private data class GithubAsset(
    val name: String? = null,
    @SerialName("content_type") val contentType: String? = null,
    val size: Long? = null,
    @SerialName("browser_download_url") val browserDownloadUrl: String? = null,
)

/**
 * Checks both the paired MileWage server (`GET /api/v1/app`) and anonymous GitHub Releases for a
 * newer APK, and streams the chosen APK into `cacheDir/updates/`.
 */
class OkHttpAppUpdater(
    /** Client for paired server requests (carries `HomeOnlyCleartext(anyHttp)`). */
    private val serverClient: OkHttpClient,
    private val cacheDir: File,
    /** Plain http only to a home address in release builds (`BuildConfig.ANY_HTTP`). */
    private val anyHttp: Boolean,
    private val githubApiUrl: String = GITHUB_RELEASES_API,
    private val githubSitePrefix: String = GITHUB_SITE_PREFIX,
    private val githubDownloadPrefix: String = GITHUB_DOWNLOAD_PREFIX,
    private val githubAssetHostSuffixes: Set<String> = GITHUB_ASSET_HOST_SUFFIXES,
    private val githubClient: OkHttpClient = defaultGithubClient(),
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val serverNoRedirectClient: OkHttpClient = serverClient.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    private val githubNoRedirectClient: OkHttpClient = githubClient.newBuilder()
        .followRedirects(false)
        .followSslRedirects(false)
        .build()

    private val githubScheme: String = githubDownloadPrefix.toHttpUrlOrNull()?.scheme ?: "https"

    suspend fun check(currentVersion: String, serverBaseUrl: String?): RemoteCheckOutcome {
        val serverResult = serverBaseUrl
            ?.trimEnd('/')
            ?.takeIf { it.isNotEmpty() && (anyHttp || HomeAddress.httpAllowed(it)) }
            ?.let { fetchServerCandidate(it) }

        val githubResult = fetchGithubCandidate()

        val picked = pickNewestUpdate(
            currentVersion = currentVersion,
            serverCandidate = serverResult?.candidate,
            githubCandidate = githubResult.candidate,
        )
        if (picked != null) return RemoteCheckOutcome.Available(picked)

        // If GitHub succeeded and returned nothing newer, we are up to date even if the home server
        // was unreachable or had no APK.
        if (githubResult.succeeded) return RemoteCheckOutcome.UpToDate

        // GitHub failed and the server did not offer a newer APK: report failure honestly.
        return RemoteCheckOutcome.Failed(githubResult.error ?: UpdateTransferError.CHECK_FAILED)
    }

    private data class SourceResult(
        val candidate: AvailableUpdate?,
        val succeeded: Boolean,
        val error: UpdateTransferError? = null,
    )

    private suspend fun fetchServerCandidate(baseUrl: String): SourceResult {
        val url = "$baseUrl/api/v1/app".toHttpUrlOrNull() ?: return SourceResult(null, false)
        val req = Request.Builder()
            .url(url)
            .header("Accept", "application/json")
            .header("User-Agent", USER_AGENT)
            .get()
            .build()
        return try {
            executeCancellable(serverNoRedirectClient.newCall(req)).use { res ->
                if (!res.isSuccessful) return SourceResult(null, false)
                val body = res.body.string()
                val parsed = HttpClients.json.decodeFromString<ServerAppResponse>(body)
                val apk = parsed.apk ?: return SourceResult(null, true)
                val rawVersion = apk.version?.trim().orEmpty()
                val version = parseVersion(rawVersion)?.normalized ?: return SourceResult(null, true)
                val candidate = AvailableUpdate(
                    version = version,
                    downloadUrl = "$baseUrl/api/v1/app/android.apk",
                    sizeBytes = apk.sizeBytes?.takeIf { it > 0 },
                    notesUrl = null,
                    source = ReleaseSource.SERVER,
                )
                SourceResult(candidate, true)
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            SourceResult(null, false)
        }
    }

    private suspend fun fetchGithubCandidate(): SourceResult {
        val url = githubApiUrl.toHttpUrlOrNull() ?: return SourceResult(null, false)
        if (url.scheme != githubScheme) return SourceResult(null, false)
        val req = Request.Builder()
            .url(url)
            .header("Accept", "application/vnd.github+json")
            .header("User-Agent", USER_AGENT)
            .get()
            .build()
        return try {
            executeCancellable(githubNoRedirectClient.newCall(req)).use { res ->
                if (!res.isSuccessful) return SourceResult(null, false)
                val body = res.body.string()
                val release = HttpClients.json.decodeFromString<GithubReleaseResponse>(body)
                val parsedVersion = parseVersion(release.tagName.orEmpty()) ?: return SourceResult(null, false)
                val version = parsedVersion.normalized
                val htmlUrl = release.htmlUrl.orEmpty()
                if (!htmlUrl.startsWith(githubSitePrefix)) {
                    return SourceResult(null, false, UpdateTransferError.UNSUPPORTED_HOST)
                }

                val apkAssets = release.assets.filter { asset ->
                    val name = asset.name.orEmpty()
                    asset.contentType.equals(APK_MIME, ignoreCase = true) ||
                        name.endsWith(".apk", ignoreCase = true)
                }
                if (apkAssets.isEmpty()) return SourceResult(null, true)
                val trustedAssets = apkAssets.filter { it.browserDownloadUrl.orEmpty().startsWith(githubDownloadPrefix) }
                val asset = trustedAssets.firstOrNull { it.name.equals("milewage-$version.apk", ignoreCase = true) }
                    ?: trustedAssets.firstOrNull()
                    ?: return SourceResult(null, false, UpdateTransferError.UNSUPPORTED_HOST)
                val downloadUrl = asset.browserDownloadUrl.orEmpty()

                SourceResult(
                    AvailableUpdate(
                        version = version,
                        downloadUrl = downloadUrl,
                        sizeBytes = asset.size?.takeIf { it > 0 },
                        notesUrl = htmlUrl,
                        source = ReleaseSource.GITHUB,
                    ),
                    succeeded = true,
                )
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            SourceResult(null, false)
        }
    }

    suspend fun downloadApk(
        update: AvailableUpdate,
        expectedServerBaseUrl: String? = null,
        onProgress: (downloadedBytes: Long, totalBytes: Long?) -> Unit,
    ): ApkDownloadOutcome {
        val declaredSize = update.sizeBytes
        if (declaredSize != null && declaredSize > MAX_APK_BYTES) {
            return ApkDownloadOutcome.Failed(UpdateTransferError.TOO_LARGE)
        }
        val safeVersion = parseVersion(update.version)?.normalized
            ?: return ApkDownloadOutcome.Failed(UpdateTransferError.DOWNLOAD_FAILED)
        val initialUrl = update.downloadUrl.toHttpUrlOrNull()
            ?: return ApkDownloadOutcome.Failed(UpdateTransferError.UNSUPPORTED_HOST)

        if (!isInitialDownloadAllowed(update.source, initialUrl, expectedServerBaseUrl)) {
            return ApkDownloadOutcome.Failed(UpdateTransferError.UNSUPPORTED_HOST)
        }

        val updatesDir = withContext(ioDispatcher) {
            File(cacheDir, UPDATES_DIR).apply {
                mkdirs()
                clearStaleFiles(this)
            }
        }
        val partFile = File(updatesDir, "milewage-$safeVersion.apk.part")
        val finalFile = File(updatesDir, "milewage-$safeVersion.apk")

        return try {
            val response = openWithValidatedRedirects(
                source = update.source,
                initialUrl = initialUrl,
                expectedServerBaseUrl = expectedServerBaseUrl,
            ) ?: return ApkDownloadOutcome.Failed(UpdateTransferError.UNSUPPORTED_HOST)

            response.use { res ->
                if (!res.isSuccessful) {
                    return ApkDownloadOutcome.Failed(UpdateTransferError.DOWNLOAD_FAILED)
                }
                val contentLength = res.body.contentLength().takeIf { it > 0 }
                if (contentLength != null && contentLength > MAX_APK_BYTES) {
                    return ApkDownloadOutcome.Failed(UpdateTransferError.TOO_LARGE)
                }
                val totalBytes = contentLength ?: declaredSize

                val downloaded = withContext(ioDispatcher) {
                    var totalRead = 0L
                    var lastReported = 0L
                    val buf = ByteArray(STREAM_BUFFER_BYTES)
                    res.body.byteStream().use { input ->
                        partFile.outputStream().use { output ->
                            while (true) {
                                currentCoroutineContext().ensureActive()
                                val read = input.read(buf)
                                if (read == -1) break
                                totalRead += read
                                if (totalRead > MAX_APK_BYTES) {
                                    throw TooLargeException()
                                }
                                output.write(buf, 0, read)
                                if (totalRead - lastReported >= PROGRESS_STEP_BYTES || (totalBytes != null && totalRead >= totalBytes)) {
                                    lastReported = totalRead
                                    onProgress(totalRead, totalBytes)
                                }
                            }
                            output.flush()
                        }
                    }
                    if (totalRead > lastReported) onProgress(totalRead, totalBytes)
                    totalRead
                }

                if (downloaded <= 0L) {
                    partFile.delete()
                    return ApkDownloadOutcome.Failed(UpdateTransferError.DOWNLOAD_FAILED)
                }
                if (declaredSize != null && downloaded != declaredSize) {
                    partFile.delete()
                    return ApkDownloadOutcome.Failed(UpdateTransferError.SIZE_MISMATCH)
                }

                val renamed = withContext(ioDispatcher) {
                    if (finalFile.exists()) finalFile.delete()
                    partFile.renameTo(finalFile)
                }
                if (!renamed) {
                    partFile.delete()
                    return ApkDownloadOutcome.Failed(UpdateTransferError.DOWNLOAD_FAILED)
                }
                ApkDownloadOutcome.Ready(finalFile, update)
            }
        } catch (_: TooLargeException) {
            partFile.delete()
            ApkDownloadOutcome.Failed(UpdateTransferError.TOO_LARGE)
        } catch (_: UnsupportedHostException) {
            partFile.delete()
            ApkDownloadOutcome.Failed(UpdateTransferError.UNSUPPORTED_HOST)
        } catch (e: CancellationException) {
            partFile.delete()
            throw e
        } catch (_: Exception) {
            partFile.delete()
            ApkDownloadOutcome.Failed(UpdateTransferError.DOWNLOAD_FAILED)
        }
    }

    private fun isInitialDownloadAllowed(
        source: ReleaseSource,
        url: HttpUrl,
        expectedServerBaseUrl: String?,
    ): Boolean = when (source) {
        ReleaseSource.GITHUB -> {
            url.scheme == githubScheme && url.toString().startsWith(githubDownloadPrefix)
        }
        ReleaseSource.SERVER -> {
            val base = expectedServerBaseUrl?.trimEnd('/')?.toHttpUrlOrNull() ?: return false
            val schemeAllowed = anyHttp || HomeAddress.httpAllowed(url.toString())
            schemeAllowed && url.scheme == base.scheme && url.host.equals(base.host, ignoreCase = true) && url.port == base.port
        }
    }

    private fun isRedirectAllowed(
        source: ReleaseSource,
        next: HttpUrl,
        previous: HttpUrl,
        expectedServerBaseUrl: String?,
    ): Boolean {
        // Never allow downgrading from HTTPS to HTTP.
        if (previous.isHttps && !next.isHttps) return false
        return when (source) {
            ReleaseSource.GITHUB -> next.scheme == githubScheme && isAllowedGithubAssetHost(next.host)
            ReleaseSource.SERVER -> {
                val base = expectedServerBaseUrl?.trimEnd('/')?.toHttpUrlOrNull() ?: return false
                val schemeAllowed = anyHttp || HomeAddress.httpAllowed(next.toString())
                schemeAllowed && next.host.equals(base.host, ignoreCase = true) && next.port == base.port
            }
        }
    }

    private fun isAllowedGithubAssetHost(host: String): Boolean {
        val h = host.lowercase()
        return githubAssetHostSuffixes.any { suffix -> h == suffix || h.endsWith(".$suffix") }
    }

    private suspend fun openWithValidatedRedirects(
        source: ReleaseSource,
        initialUrl: HttpUrl,
        expectedServerBaseUrl: String?,
    ): Response? {
        val client = if (source == ReleaseSource.GITHUB) githubNoRedirectClient else serverNoRedirectClient
        var current = initialUrl
        repeat(MAX_REDIRECTS + 1) { hop ->
            val req = Request.Builder()
                .url(current)
                .header("Accept", if (source == ReleaseSource.GITHUB) "application/octet-stream" else APK_MIME)
                .header("User-Agent", USER_AGENT)
                .get()
                .build()
            val response = executeCancellable(client.newCall(req))
            if (response.code !in REDIRECT_CODES) return response

            val location = response.header("Location")
            response.close()
            if (location.isNullOrBlank() || hop == MAX_REDIRECTS) {
                throw UnsupportedHostException()
            }
            val next = current.resolve(location) ?: throw UnsupportedHostException()
            if (!isRedirectAllowed(source, next, current, expectedServerBaseUrl)) {
                throw UnsupportedHostException()
            }
            current = next
        }
        return null
    }

    private fun clearStaleFiles(dir: File) {
        dir.listFiles()?.forEach { file ->
            if (file.isFile && (file.name.endsWith(".apk", ignoreCase = true) || file.name.endsWith(".part", ignoreCase = true))) {
                file.delete()
            }
        }
    }

    private suspend fun executeCancellable(call: Call): Response = suspendCancellableCoroutine { cont ->
        cont.invokeOnCancellation { call.cancel() }
        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (cont.isActive) cont.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                if (cont.isActive) {
                    cont.resume(response)
                } else {
                    response.close()
                }
            }
        })
    }

    private class TooLargeException : IOException()

    private class UnsupportedHostException : IOException()

    companion object {
        const val REPO = "raiz-toff/Milewage"
        const val GITHUB_RELEASES_API = "https://api.github.com/repos/$REPO/releases/latest"
        const val GITHUB_SITE_PREFIX = "https://github.com/$REPO/"
        const val GITHUB_DOWNLOAD_PREFIX = "https://github.com/$REPO/releases/download/"
        val GITHUB_ASSET_HOST_SUFFIXES = setOf("github.com", "githubusercontent.com")
        const val USER_AGENT = "milewage-android"
        const val APK_MIME = "application/vnd.android.package-archive"
        const val UPDATES_DIR = "updates"
        const val MAX_APK_BYTES = 200L * 1024L * 1024L
        private const val STREAM_BUFFER_BYTES = 16 * 1024
        private const val PROGRESS_STEP_BYTES = 64 * 1024L
        private const val MAX_REDIRECTS = 5
        private val REDIRECT_CODES = setOf(301, 302, 303, 307, 308)

        fun create(cacheDir: File, anyHttp: Boolean): OkHttpAppUpdater = OkHttpAppUpdater(
            serverClient = HttpClients.create(anyHttp = anyHttp),
            cacheDir = cacheDir,
            anyHttp = anyHttp,
        )

        fun defaultGithubClient(): OkHttpClient = HttpClients.create(anyHttp = false).newBuilder()
            .followRedirects(false)
            .followSslRedirects(false)
            .connectTimeout(15, TimeUnit.SECONDS)
            .readTimeout(60, TimeUnit.SECONDS)
            .build()
    }
}
