package app.milewage.phone.platform

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import androidx.core.net.toUri
import app.milewage.core.update.AvailableUpdate
import app.milewage.data.MileWageData
import app.milewage.data.update.ApkDownloadOutcome
import app.milewage.data.update.OkHttpAppUpdater
import app.milewage.data.update.RemoteCheckOutcome
import app.milewage.data.update.UpdateTransferError
import app.milewage.phone.BuildConfig
import app.milewage.phone.logic.checkedUrl
import app.milewage.phone.model.DownloadOutcome
import app.milewage.phone.model.InstallLaunchOutcome
import app.milewage.phone.model.UpdateCheckResult
import app.milewage.phone.model.UpdatePort
import app.milewage.phone.model.UpdateProblem
import java.io.File
import java.security.MessageDigest

/**
 * Real Android implementation of [UpdatePort]: checks paired server + GitHub Releases, streams APKs
 * into `cacheDir/updates/`, verifies package name, versionCode and signing certificates before
 * handing off to the system package installer via FileProvider.
 */
class AndroidAppUpdater(
    private val context: Context,
    private val data: MileWageData,
    override val supported: Boolean = BuildConfig.SELF_UPDATE,
) : UpdatePort {
    private val appContext = context.applicationContext
    private val updater = OkHttpAppUpdater.create(
        cacheDir = appContext.cacheDir,
        anyHttp = BuildConfig.ANY_HTTP,
    )

    private suspend fun pairedServerBaseUrl(): String? {
        if (data.isDemo()) return null
        val state = data.pairing.load() ?: return null
        return state.credential.checkedUrl(data.pairing.where).trimEnd('/')
    }

    override suspend fun check(currentVersion: String): UpdateCheckResult {
        if (!supported) return UpdateCheckResult.Failed(UpdateProblem.CHECK_FAILED)
        return when (val res = updater.check(currentVersion, pairedServerBaseUrl())) {
            RemoteCheckOutcome.UpToDate -> UpdateCheckResult.UpToDate
            is RemoteCheckOutcome.Available -> UpdateCheckResult.Available(res.update)
            is RemoteCheckOutcome.Failed -> UpdateCheckResult.Failed(res.error.toProblem())
        }
    }

    override suspend fun download(
        update: AvailableUpdate,
        onProgress: (downloadedBytes: Long, totalBytes: Long?) -> Unit,
    ): DownloadOutcome {
        if (!supported) return DownloadOutcome.Failed(UpdateProblem.DOWNLOAD_FAILED)
        val serverBase = pairedServerBaseUrl()
        return when (val res = updater.downloadApk(update, serverBase, onProgress)) {
            is ApkDownloadOutcome.Ready -> DownloadOutcome.Ready(res.file.absolutePath, res.update)
            is ApkDownloadOutcome.Failed -> DownloadOutcome.Failed(res.error.toProblem())
        }
    }

    override fun verify(apkPath: String): UpdateProblem? {
        if (!supported) return UpdateProblem.INSTALL_FAILED
        val updatesDir = File(appContext.cacheDir, OkHttpAppUpdater.UPDATES_DIR).canonicalFile
        val file = File(apkPath).canonicalFile
        if (!file.exists() || !file.isFile || file.parentFile != updatesDir) {
            return UpdateProblem.CORRUPT_APK
        }

        val pm = appContext.packageManager
        val archive = readArchiveInfo(pm, file.absolutePath) ?: return UpdateProblem.CORRUPT_APK
        if (archive.packageName != appContext.packageName) {
            return UpdateProblem.WRONG_PACKAGE
        }
        val archiveVersionCode = PackageInfoCompat.getLongVersionCode(archive)
        if (archiveVersionCode <= BuildConfig.VERSION_CODE.toLong()) {
            return UpdateProblem.NOT_NEWER_BUILD
        }
        val installed = readInstalledInfo(pm) ?: return UpdateProblem.SIGNATURE_MISMATCH
        if (!signingCertificatesMatch(installed, archive)) {
            return UpdateProblem.SIGNATURE_MISMATCH
        }
        return null
    }

    override fun canRequestInstalls(): Boolean = supported && appContext.packageManager.canRequestPackageInstalls()

    override fun openInstallPermissionSettings(): Boolean {
        if (!supported) return false
        val intent = Intent(
            Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            "package:${appContext.packageName}".toUri(),
        ).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching {
            appContext.startActivity(intent)
            true
        }.getOrDefault(false)
    }

    override fun launchInstaller(apkPath: String): InstallLaunchOutcome {
        if (!supported) return InstallLaunchOutcome.Failed(UpdateProblem.INSTALL_FAILED)
        val problem = verify(apkPath)
        if (problem != null) {
            runCatching { File(apkPath).delete() }
            return InstallLaunchOutcome.Failed(problem)
        }
        if (!canRequestInstalls()) return InstallLaunchOutcome.NeedsPermission

        val file = File(apkPath)
        val uri = runCatching {
            FileProvider.getUriForFile(appContext, "${appContext.packageName}.apkprovider", file)
        }.getOrElse {
            return InstallLaunchOutcome.Failed(UpdateProblem.INSTALL_FAILED)
        }
        val intent = Intent(Intent.ACTION_VIEW)
            .setDataAndType(uri, OkHttpAppUpdater.APK_MIME)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
        return runCatching {
            appContext.startActivity(intent)
            InstallLaunchOutcome.Launched
        }.getOrElse {
            InstallLaunchOutcome.Failed(UpdateProblem.INSTALL_FAILED)
        }
    }

    private fun readArchiveInfo(pm: PackageManager, path: String): PackageInfo? = runCatching {
        when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> {
                pm.getPackageArchiveInfo(
                    path,
                    PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()),
                )
            }
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.P -> {
                pm.getPackageArchiveInfo(path, PackageManager.GET_SIGNING_CERTIFICATES)
            }
            else -> {
                @Suppress("DEPRECATION")
                pm.getPackageArchiveInfo(path, PackageManager.GET_SIGNATURES)
            }
        }
    }.getOrNull()

    private fun readInstalledInfo(pm: PackageManager): PackageInfo? = runCatching {
        when {
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU -> {
                pm.getPackageInfo(
                    appContext.packageName,
                    PackageManager.PackageInfoFlags.of(PackageManager.GET_SIGNING_CERTIFICATES.toLong()),
                )
            }
            Build.VERSION.SDK_INT >= Build.VERSION_CODES.P -> {
                pm.getPackageInfo(appContext.packageName, PackageManager.GET_SIGNING_CERTIFICATES)
            }
            else -> {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(appContext.packageName, PackageManager.GET_SIGNATURES)
            }
        }
    }.getOrNull()

    private fun signingCertificatesMatch(installed: PackageInfo, archive: PackageInfo): Boolean {
        val installedDigests = certificateDigests(installed)
        val archiveDigests = certificateDigests(archive)
        if (installedDigests.isEmpty() || archiveDigests.isEmpty()) return false
        return installedDigests == archiveDigests
    }

    private fun certificateDigests(info: PackageInfo): Set<String> {
        val bytesList: List<ByteArray> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val signingInfo = info.signingInfo ?: return emptySet()
            val sigs = if (signingInfo.hasMultipleSigners()) {
                signingInfo.apkContentsSigners
            } else {
                signingInfo.signingCertificateHistory
            } ?: return emptySet()
            sigs.map { it.toByteArray() }
        } else {
            @Suppress("DEPRECATION")
            val sigs = info.signatures ?: return emptySet()
            sigs.map { it.toByteArray() }
        }
        return bytesList.map(::sha256Hex).toSet()
    }

    private fun sha256Hex(bytes: ByteArray): String {
        val digest = MessageDigest.getInstance("SHA-256").digest(bytes)
        return buildString(digest.size * 2) {
            for (b in digest) append("%02x".format(b))
        }
    }

    private fun UpdateTransferError.toProblem(): UpdateProblem = when (this) {
        UpdateTransferError.CHECK_FAILED -> UpdateProblem.CHECK_FAILED
        UpdateTransferError.DOWNLOAD_FAILED -> UpdateProblem.DOWNLOAD_FAILED
        UpdateTransferError.TOO_LARGE -> UpdateProblem.TOO_LARGE
        UpdateTransferError.SIZE_MISMATCH -> UpdateProblem.SIZE_MISMATCH
        UpdateTransferError.UNSUPPORTED_HOST -> UpdateProblem.UNSUPPORTED_HOST
    }
}
