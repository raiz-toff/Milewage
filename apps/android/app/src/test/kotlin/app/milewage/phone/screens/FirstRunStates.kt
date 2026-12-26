package app.milewage.phone.screens

import app.milewage.core.connect.ConnectFailure
import app.milewage.core.connect.Where
import app.milewage.data.prefs.AppTheme
import app.milewage.phone.logic.ConnectError
import app.milewage.phone.logic.ConnectionCheck
import app.milewage.phone.logic.PermissionFacts
import app.milewage.phone.logic.PermissionLadder
import app.milewage.phone.logic.Runtime
import app.milewage.phone.logic.ServerFacts
import app.milewage.phone.support.CIVIC
import app.milewage.phone.support.CREDENTIAL
import app.milewage.phone.support.PAIRED_STATE
import app.milewage.phone.support.VAN
import app.milewage.phone.ui.firstrun.ConnectState
import app.milewage.phone.ui.firstrun.SetupState
import app.milewage.phone.ui.firstrun.TailscaleState
import app.milewage.phone.ui.permissions.PermissionsState
import app.milewage.phone.ui.settings.AppInfo
import app.milewage.phone.ui.settings.LibraryRow
import app.milewage.phone.ui.settings.SettingsState

/** The first-run, permissions and Settings states the tests and the screenshots draw. */
object FirstRunStates {
    val connect = ConnectState()
    val connectTailscaleOff = connect.copy(error = ConnectError.Failed(ConnectFailure.TailscaleOff))
    val connectHomeUnreachable = connect.copy(error = ConnectError.Failed(ConnectFailure.HomeUnreachable("http://192.168.1.20:8080")))
    val connectBusy = connect.copy(busy = true)

    val tailscaleMissing = TailscaleState(installed = false, on = null)
    val tailscaleOff = TailscaleState(installed = true, on = false)
    val tailscaleReady = TailscaleState(installed = true, on = true)

    val facts = ServerFacts.of(PAIRED_STATE)
    val connected = SetupState(facts, listOf(CIVIC, VAN), checking = false)
    val connectedNoVehicle = SetupState(facts, emptyList(), checking = false)
    val connectedHomeOnly = SetupState(
        ServerFacts.of(PAIRED_STATE.copy(credential = CREDENTIAL.copy(baseUrl = "http://192.168.1.20:8080", awayUrl = null))),
        null,
        checking = false,
    )

    private val nothing = PermissionFacts(
        sdk = 35,
        locationSwitch = true,
        precise = Runtime(false),
        approximateOnly = false,
        background = Runtime(false),
        notificationsPermission = Runtime(false),
        notificationsOn = false,
        batteryExempt = false,
        maker = "Google",
    )

    private fun perms(f: PermissionFacts) = PermissionsState(
        PermissionLadder.steps(f),
        PermissionLadder.mode(f),
        PermissionLadder.battery(f.maker),
        "Allow all the time",
    )

    val permsNothing = perms(nothing)
    val permsWhileInUse = perms(nothing.copy(precise = Runtime(true), notificationsPermission = Runtime(true), notificationsOn = true, maker = "samsung"))
    val permsBlocked = perms(
        nothing.copy(
            locationSwitch = false,
            precise = Runtime(false, asked = true, rationale = false),
            notificationsPermission = Runtime(false, asked = true, rationale = false),
        ),
    )
    val permsApproximate = perms(nothing.copy(approximateOnly = true))
    val permsAll = perms(
        nothing.copy(precise = Runtime(true), background = Runtime(true), notificationsPermission = Runtime(true), notificationsOn = true, batteryExempt = true),
    )

    val info = AppInfo("0.3.0", 3, 4)

    val settings = SettingsState(
        facts = facts,
        where = Where.HOME,
        check = ConnectionCheck.Ok(Where.HOME),
        display = ScreenStates.settings,
        theme = AppTheme.SYSTEM,
        helpBase = "http://192.168.1.20:8080",
    )
    /** Settings with two shifts recorded for another server, under Sending. */
    val settingsOtherServer = settings.copy(otherServer = app.milewage.core.sync.OtherServerShifts(2, 1_204, listOf("old-box.tail9876.ts.net"), 1_000))

    val settingsTrouble = settings.copy(
        where = Where.AWAY,
        check = ConnectionCheck.Failed(ConnectError.Failed(ConnectFailure.TailscaleOff)),
        unsentShifts = 2,
        unsentFixes = 340,
        nudgeMs = 0,
        theme = AppTheme.DARK,
        helpBase = null,
    )

    val updateOffer = app.milewage.core.update.AvailableUpdate(
        version = "0.4.0",
        downloadUrl = "https://github.com/raiz-toff/Milewage/releases/download/v0.4.0/milewage-0.4.0.apk",
        sizeBytes = 14_200_000L,
        notesUrl = "https://github.com/raiz-toff/Milewage/releases/tag/v0.4.0",
        source = app.milewage.core.update.ReleaseSource.GITHUB,
    )

    val settingsUpdateAvailable = settings.copy(
        updateSupported = true,
        update = app.milewage.phone.ui.settings.AppUpdateState.Available(updateOffer),
    )

    val settingsUpdateSignatureError = settings.copy(
        updateSupported = true,
        update = app.milewage.phone.ui.settings.AppUpdateState.Failed(
            app.milewage.phone.model.UpdateProblem.SIGNATURE_MISMATCH,
            updateOffer,
        ),
    )

    val libraries = listOf(
        LibraryRow("AndroidX Camera Core", "1.6.2", listOf("Apache-2.0"), "https://developer.android.com/jetpack/androidx/releases/camera"),
        LibraryRow("OkHttp", "5.5.1", listOf("Apache-2.0"), "https://square.github.io/okhttp/"),
        LibraryRow("ZXing Core", "3.5.4", listOf("Apache-2.0"), null),
    )
}
