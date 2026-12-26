package app.milewage.phone.model

import app.milewage.core.update.AvailableUpdate

/** Driver-facing failure categories for in-app update checks, downloads and installs. */
enum class UpdateProblem {
    CHECK_FAILED,
    DOWNLOAD_FAILED,
    TOO_LARGE,
    SIZE_MISMATCH,
    CORRUPT_APK,
    WRONG_PACKAGE,
    NOT_NEWER_BUILD,
    SIGNATURE_MISMATCH,
    INSTALL_FAILED,
    UNSUPPORTED_HOST,
}

sealed interface UpdateCheckResult {
    data object UpToDate : UpdateCheckResult

    data class Available(val update: AvailableUpdate) : UpdateCheckResult

    data class Failed(val problem: UpdateProblem) : UpdateCheckResult
}

sealed interface DownloadOutcome {
    data class Ready(val apkPath: String, val update: AvailableUpdate) : DownloadOutcome

    data class Failed(val problem: UpdateProblem) : DownloadOutcome
}

sealed interface InstallLaunchOutcome {
    data object Launched : InstallLaunchOutcome

    data object NeedsPermission : InstallLaunchOutcome

    data class Failed(val problem: UpdateProblem) : InstallLaunchOutcome
}

/** In-app APK updater seam so [SettingsViewModel] runs on the JVM with a fake. */
interface UpdatePort {
    val supported: Boolean

    suspend fun check(currentVersion: String): UpdateCheckResult

    suspend fun download(
        update: AvailableUpdate,
        onProgress: (downloadedBytes: Long, totalBytes: Long?) -> Unit,
    ): DownloadOutcome

    /** Returns null when the APK passes archive, package, versionCode and signature verification. */
    fun verify(apkPath: String): UpdateProblem? = null

    fun canRequestInstalls(): Boolean

    fun openInstallPermissionSettings(): Boolean

    fun launchInstaller(apkPath: String): InstallLaunchOutcome
}

/** Used on Google Play builds (where self-update is disabled) and as a default in unrelated tests. */
object UnsupportedUpdatePort : UpdatePort {
    override val supported: Boolean = false

    override suspend fun check(currentVersion: String): UpdateCheckResult = UpdateCheckResult.Failed(UpdateProblem.CHECK_FAILED)

    override suspend fun download(
        update: AvailableUpdate,
        onProgress: (downloadedBytes: Long, totalBytes: Long?) -> Unit,
    ): DownloadOutcome = DownloadOutcome.Failed(UpdateProblem.DOWNLOAD_FAILED)

    override fun canRequestInstalls(): Boolean = false

    override fun openInstallPermissionSettings(): Boolean = false

    override fun launchInstaller(apkPath: String): InstallLaunchOutcome = InstallLaunchOutcome.Failed(UpdateProblem.INSTALL_FAILED)
}
