package app.milewage.phone.ui.settings

import android.content.ActivityNotFoundException
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.RadioButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.res.pluralStringResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.core.net.toUri
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LifecycleEventEffect
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import app.milewage.core.connect.Where
import app.milewage.core.format.DistanceUnit
import app.milewage.core.format.TimeFormat
import app.milewage.core.update.ReleaseSource
import app.milewage.data.prefs.Accent
import app.milewage.data.prefs.AppTheme
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.dynamicDarkColorScheme
import androidx.compose.material3.dynamicLightColorScheme
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import app.milewage.phone.ui.theme.LocalDarkTheme
import app.milewage.phone.ui.theme.Motion
import app.milewage.phone.ui.theme.accentSwatch
import app.milewage.phone.R
import app.milewage.phone.logic.ConnectFix
import app.milewage.phone.logic.ConnectionCheck
import app.milewage.phone.logic.HelpLinks
import app.milewage.phone.logic.NudgeChoices
import app.milewage.phone.model.Countries
import app.milewage.phone.model.UpdateProblem
import app.milewage.phone.ui.Texts
import app.milewage.phone.ui.ViewModels
import app.milewage.phone.ui.components.ConfirmHost
import app.milewage.phone.ui.components.ConfirmRequest
import app.milewage.phone.ui.components.IconTile
import app.milewage.phone.ui.components.ListRow
import app.milewage.phone.ui.components.TileTone
import app.milewage.phone.ui.components.LocalSnackbars
import app.milewage.phone.ui.components.NoticeCard
import app.milewage.phone.ui.components.DemoMark
import app.milewage.phone.ui.components.OtherServerCard
import app.milewage.phone.ui.components.otherServerDeleteRequest
import app.milewage.phone.ui.components.RowDivider
import app.milewage.phone.ui.components.Rows
import app.milewage.phone.ui.components.Screen
import app.milewage.phone.ui.components.Tone
import app.milewage.phone.ui.components.rememberConfirmState
import app.milewage.phone.ui.icons.Icons
import app.milewage.phone.ui.theme.wallpaperColoursAvailable
import kotlinx.coroutines.launch
import app.milewage.phone.ui.theme.surfaces

/** The public source of MileWage (AGPL-3.0: the README's repository). */
const val SOURCE_URL = "https://github.com/raiz-toff/Milewage"

/** What Settings' rows do. */
interface SettingsActions {
    fun check()

    fun openTailscale()

    fun disconnect()

    fun setNudge(minutes: Int)

    fun setTheme(theme: AppTheme)

    fun setWallpaper(on: Boolean)

    fun setAccent(accent: Accent) {}

    fun sendNow()

    fun openHelp(page: HelpLinks.Page)

    fun openPermissions()

    fun openLicences()

    fun openSource()

    fun openDiagnostics()

    /** Another server's shifts: delete them from the phone (asks first). */
    fun deleteOtherServer()

    fun leaveDemo() {}

    fun checkUpdate() {}

    fun startUpdate() {}

    fun cancelUpdateDownload() {}

    fun allowInstallPermission() {}

    fun installUpdate() {}

    fun retryUpdate() {}

    fun openUpdateRelease() {}
}

@Composable
fun SettingsRoute(
    onOpenPermissions: () -> Unit,
    onOpenLicences: () -> Unit,
    onOpenDiagnostics: () -> Unit,
    info: AppInfo,
    vm: SettingsViewModel = viewModel(factory = ViewModels.settings()),
) {
    val state by vm.state.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val res = LocalResources.current
    val snackbars = LocalSnackbars.current
    val confirm = rememberConfirmState()
    val scope = rememberCoroutineScope()
    LifecycleEventEffect(Lifecycle.Event.ON_RESUME) { vm.onResume() }

    fun browse(url: String) {
        try {
            context.startActivity(Intent(Intent.ACTION_VIEW, url.toUri()).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        } catch (_: ActivityNotFoundException) {
            scope.launch { snackbars.show(res.getString(R.string.browser_missing)) }
        }
    }

    val actions = remember(vm) {
        object : SettingsActions {
            override fun check() = vm.check()

            override fun openTailscale() = vm.openTailscale()

            override fun disconnect() = vm.disconnect()

            override fun setNudge(minutes: Int) = vm.setNudge(minutes)

            override fun setTheme(theme: AppTheme) = vm.setTheme(theme)

            override fun setWallpaper(on: Boolean) = vm.setWallpaper(on)

            override fun setAccent(accent: Accent) = vm.setAccent(accent)

            override fun sendNow() = vm.sendNow()

            override fun openHelp(page: HelpLinks.Page) {
                state.helpBase?.let { browse(it + page.path) }
            }

            override fun openPermissions() = onOpenPermissions()

            override fun openLicences() = onOpenLicences()

            override fun openSource() = browse(SOURCE_URL)

            override fun openDiagnostics() = onOpenDiagnostics()

            override fun leaveDemo() = vm.leaveDemo()

            override fun checkUpdate() = vm.checkUpdate()

            override fun startUpdate() = vm.startUpdate()

            override fun cancelUpdateDownload() = vm.cancelUpdateDownload()

            override fun allowInstallPermission() = vm.allowInstallPermission()

            override fun installUpdate() = vm.installUpdate()

            override fun retryUpdate() = vm.retryUpdate()

            override fun openUpdateRelease() {
                val failed = vm.state.value.update as? AppUpdateState.Failed
                failed?.update?.notesUrl?.let(::browse)
            }

            override fun deleteOtherServer() {
                val n = vm.state.value.otherServer.shifts
                if (n > 0) confirm.ask(otherServerDeleteRequest(res, n) { vm.deleteOtherServer() })
            }
        }
    }

    LaunchedEffect(vm) {
        vm.events.collect { e ->
            when (e) {
                is SettingsEvent.AskUnpair -> confirm.ask(
                    ConfirmRequest(
                        title = res.getString(R.string.unpair_title),
                        text = res.getString(R.string.unpair_text, e.host),
                        confirmLabel = res.getString(R.string.unpair_confirm),
                        destructive = true,
                        onConfirm = { vm.confirmDisconnect() },
                    ),
                )
                is SettingsEvent.AskLeaveUnsent -> confirm.ask(
                    ConfirmRequest(
                        title = res.getString(R.string.unpair_unsent_title),
                        text = res.getString(
                            R.string.unpair_unsent_text,
                            res.getQuantityString(R.plurals.sync_unsent_shifts, e.shifts, e.shifts),
                            e.host,
                        ),
                        confirmLabel = res.getString(R.string.unpair_anyway),
                        destructive = true,
                        onConfirm = { vm.confirmDisconnect(confirmed = true) },
                    ),
                )
                SettingsEvent.EndShiftFirst -> snackbars.show(res.getString(R.string.unpair_running))
                SettingsEvent.EndShiftBeforeUpdate -> snackbars.show(res.getString(R.string.update_running))
                SettingsEvent.Disconnected -> snackbars.show(res.getString(R.string.unpair_done))
                SettingsEvent.DisconnectFailed -> snackbars.show(res.getString(R.string.unpair_failed), res.getString(R.string.try_again)) { vm.disconnect() }
                is SettingsEvent.Sent -> snackbars.show(res.getString(if (e.done) R.string.sync_all_sent else R.string.sync_still_waiting))
                is SettingsEvent.OtherServerDeleted -> snackbars.show(res.getQuantityString(R.plurals.other_server_deleted, e.shifts, e.shifts))
                SettingsEvent.DeleteFailed -> snackbars.show(res.getString(R.string.delete_failed))
                is SettingsEvent.AskLeaveDemo -> confirm.ask(
                    ConfirmRequest(
                        title = res.getString(R.string.leave_demo_title),
                        text = res.getString(if (e.running) R.string.leave_demo_text_running else R.string.leave_demo_text),
                        confirmLabel = res.getString(R.string.leave_demo_confirm),
                        destructive = true,
                        onConfirm = { vm.confirmLeaveDemo() },
                    ),
                )
                SettingsEvent.LeaveDemoFailed -> snackbars.show(res.getString(R.string.leave_demo_failed), res.getString(R.string.try_again)) { vm.confirmLeaveDemo() }
            }
        }
    }

    SettingsContent(state, info, actions)
    ConfirmHost(confirm)
}

@Composable
fun SettingsContent(state: SettingsState, info: AppInfo, actions: SettingsActions) {
    var nudgeOpen by rememberSaveable { mutableStateOf(false) }
    var themeOpen by rememberSaveable { mutableStateOf(false) }
    Screen(title = stringResource(R.string.nav_settings)) {
        if (state.demo) item(key = "demo") { DemoMark() }
        item(key = "server") { if (state.demo) DemoServerSection() else ServerSection(state, actions) }
        item(key = "phone") {
            Rows(label = stringResource(R.string.settings_phone)) {
                ListRow(
                    headline = stringResource(R.string.settings_permissions),
                    supporting = stringResource(R.string.settings_permissions_body),
                    leading = { IconTile(Icons.Location, tone = TileTone.Kind(2)) },
                    trailing = { Icon(Icons.ChevronRight, null) },
                    onClick = actions::openPermissions,
                )
                RowDivider()
                // Destructive: Material's error colour, and it asks first.
                if (state.demo) {
                    ListRow(
                        headline = stringResource(R.string.settings_leave_demo),
                        supporting = stringResource(R.string.settings_leave_demo_body),
                        leading = { IconTile(Icons.Close, tone = TileTone.Problem) },
                        headlineColor = MaterialTheme.colorScheme.error,
                        onClick = actions::leaveDemo,
                    )
                } else {
                    ListRow(
                        headline = stringResource(R.string.settings_disconnect),
                        supporting = state.facts?.let { stringResource(R.string.settings_disconnect_body, it.host) },
                        leading = { IconTile(Icons.Close, tone = TileTone.Problem) },
                        headlineColor = MaterialTheme.colorScheme.error,
                        onClick = actions::disconnect,
                    )
                }
            }
        }
        item(key = "tracking") { TrackingSection(state) { nudgeOpen = true } }
        // Nothing is sent in the demo: no sending section to read.
        if (!state.demo) item(key = "sending") { SendingSection(state, actions) }
        item(key = "appearance") {
            val haptics = LocalHapticFeedback.current
            Rows(label = stringResource(R.string.settings_appearance)) {
                ListRow(
                    headline = stringResource(R.string.settings_theme),
                    supporting = stringResource(Texts.theme(state.theme)),
                    leading = { IconTile(Icons.DarkMode) },
                    onClick = { themeOpen = true },
                )
                RowDivider()
                ColourRow(
                    accent = state.accent,
                    wallpaper = state.wallpaper && wallpaperColoursAvailable,
                    onAccent = {
                        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        if (state.wallpaper) actions.setWallpaper(false)
                        actions.setAccent(it)
                    },
                    onWallpaper = {
                        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                        actions.setWallpaper(true)
                    },
                )
            }
        }
        item(key = "units") { UnitsSection(state) }
        if (state.helpBase != null) item(key = "help") { HelpSection(actions) }
        item(key = "about") {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Rows(label = stringResource(R.string.settings_about)) {
                    ListRow(stringResource(R.string.settings_version), supporting = stringResource(R.string.settings_version_value, info.version, info.build), leading = { IconTile(Icons.Info) })
                    if (state.updateSupported) {
                        RowDivider()
                        AppUpdateRow(state.update, actions)
                    }
                    RowDivider()
                    ListRow(stringResource(R.string.settings_engine), supporting = stringResource(R.string.settings_engine_value, info.engine), leading = { IconTile(Icons.Route) })
                    RowDivider()
                    ListRow(
                        stringResource(R.string.settings_licences),
                        supporting = stringResource(R.string.settings_licences_body),
                        leading = { IconTile(Icons.Licences) },
                        trailing = { Icon(Icons.ChevronRight, null) },
                        onClick = actions::openLicences,
                    )
                    RowDivider()
                    ListRow(
                        stringResource(R.string.settings_source),
                        supporting = stringResource(R.string.settings_source_body),
                        leading = { IconTile(Icons.Code) },
                        trailing = { Icon(Icons.OpenInNew, null) },
                        onClick = actions::openSource,
                    )
                    RowDivider()
                    ListRow(
                        headline = stringResource(R.string.settings_diagnostics),
                        supporting = stringResource(R.string.settings_diagnostics_body),
                        leading = { IconTile(Icons.Maintenance) },
                        trailing = { Icon(Icons.ChevronRight, null) },
                        onClick = actions::openDiagnostics,
                    )
                }
                val failed = state.update as? AppUpdateState.Failed
                if (state.updateSupported && failed != null) {
                    val notesUrl = failed.update?.notesUrl
                    val preferOpenRelease = notesUrl != null && failed.problem in setOf(
                        UpdateProblem.SIGNATURE_MISMATCH,
                        UpdateProblem.WRONG_PACKAGE,
                        UpdateProblem.CORRUPT_APK,
                        UpdateProblem.UNSUPPORTED_HOST,
                    )
                    NoticeCard(
                        title = stringResource(Texts.updateProblem(failed.problem)),
                        icon = Icons.Error,
                        tone = Tone.PROBLEM,
                        actionLabel = stringResource(if (preferOpenRelease) R.string.update_open_release else R.string.try_again),
                        onAction = { if (preferOpenRelease) actions.openUpdateRelease() else actions.retryUpdate() },
                        secondaryLabel = if (!preferOpenRelease && notesUrl != null) stringResource(R.string.update_open_release) else null,
                        onSecondary = if (!preferOpenRelease && notesUrl != null) actions::openUpdateRelease else null,
                    )
                }
            }
        }
    }
    if (nudgeOpen) {
        val current = (state.nudgeMs / 60_000).toInt()
        ChoiceDialog(
            title = stringResource(R.string.nudge_dialog_title),
            text = stringResource(R.string.nudge_dialog_text),
            choices = NudgeChoices.of(state.nudgeMs),
            selected = current,
            label = { nudgeLabel(it) },
            onPick = {
                actions.setNudge(it)
                nudgeOpen = false
            },
            onDismiss = { nudgeOpen = false },
        )
    }
    if (themeOpen) {
        ChoiceDialog(
            title = stringResource(R.string.settings_theme),
            text = null,
            choices = AppTheme.entries,
            selected = state.theme,
            label = { stringResource(Texts.theme(it)) },
            onPick = {
                actions.setTheme(it)
                themeOpen = false
            },
            onDismiss = { themeOpen = false },
        )
    }
}

@androidx.annotation.StringRes
private fun accentName(a: Accent): Int = when (a) {
    Accent.LANE -> R.string.accent_lane
    Accent.BLUE -> R.string.accent_blue
    Accent.TEAL -> R.string.accent_teal
    Accent.VIOLET -> R.string.accent_violet
}

/**
 * Settings > Colour: one tap on a swatch, no dialog. The four accents, then (Android 12 and later)
 * the wallpaper's own colour. The chosen one carries a check and a ring; its name is the row's
 * second line, and TalkBack reads each swatch as a radio button by name.
 */
@Composable
private fun ColourRow(accent: Accent, wallpaper: Boolean, onAccent: (Accent) -> Unit, onWallpaper: () -> Unit) {
    val chosen = if (wallpaper) stringResource(R.string.colour_wallpaper) else stringResource(accentName(accent))
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, top = 12.dp, bottom = 12.dp), verticalAlignment = Alignment.Top) {
        Box(Modifier.padding(top = 2.dp)) { IconTile(Icons.Palette) }
        Column(Modifier.padding(start = 16.dp).weight(1f)) {
            Text(stringResource(R.string.settings_colour), style = MaterialTheme.typography.bodyLarge)
            Text(chosen, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Row(Modifier.padding(top = 8.dp).selectableGroup(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                Accent.entries.forEach { a ->
                    val (fill, label) = accentSwatch(a)
                    Swatch(stringResource(accentName(a)), fill, label, selected = !wallpaper && a == accent) { onAccent(a) }
                }
                if (wallpaperColoursAvailable) {
                    val context = LocalContext.current
                    val dark = LocalDarkTheme.current
                    val scheme = remember(dark) { if (dark) dynamicDarkColorScheme(context) else dynamicLightColorScheme(context) }
                    Swatch(stringResource(R.string.colour_wallpaper), scheme.primaryContainer, scheme.onPrimaryContainer, selected = wallpaper, wallpaperMark = true, onClick = onWallpaper)
                }
            }
        }
    }
}

/** One colour: a 40 dp dot in a 48 dp target; chosen, it shows a check and an ink ring. */
@Composable
private fun Swatch(name: String, fill: Color, label: Color, selected: Boolean, wallpaperMark: Boolean = false, onClick: () -> Unit) {
    val ring by animateDpAsState(if (selected) 2.dp else 0.dp, tween(Motion.SHORT), label = "ring")
    Box(
        Modifier
            .size(48.dp)
            .clip(CircleShape)
            .selectable(selected = selected, role = Role.RadioButton, onClick = onClick)
            .semantics { contentDescription = name },
        contentAlignment = Alignment.Center,
    ) {
        if (ring > 0.dp) Box(Modifier.size(46.dp).border(ring, MaterialTheme.colorScheme.onSurface, CircleShape))
        Box(Modifier.size(if (selected) 36.dp else 40.dp).background(fill, CircleShape), contentAlignment = Alignment.Center) {
            when {
                selected -> Icon(Icons.Check, contentDescription = null, tint = label, modifier = Modifier.size(20.dp))
                wallpaperMark -> Icon(Icons.Palette, contentDescription = null, tint = label, modifier = Modifier.size(18.dp))
            }
        }
    }
}

@Composable
private fun nudgeLabel(minutes: Int): String =
    if (minutes == 0) stringResource(R.string.nudge_off) else pluralStringResource(R.plurals.nudge_minutes, minutes, minutes)

/** The demo's "server": in this app, on this phone; nothing to check or connect. */
@Composable
private fun DemoServerSection() {
    Rows(label = stringResource(R.string.settings_server)) {
        ListRow(
            headline = stringResource(R.string.demo_server),
            supporting = stringResource(R.string.demo_server_body),
            leading = { IconTile(Icons.Server, tone = TileTone.Kind(0)) },
        )
    }
}

/** The server: its two addresses (host names), which one the phone uses, and the connection. */
@Composable
private fun ServerSection(state: SettingsState, actions: SettingsActions) {
    val f = state.facts
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Rows(label = stringResource(R.string.settings_server)) {
            if (f == null) {
                ListRow(stringResource(R.string.settings_not_paired))
                return@Rows
            }
            ListRow(
                headline = stringResource(R.string.row_home),
                supporting = f.homeHost?.let { if (state.where == Where.HOME) stringResource(R.string.settings_using_now, it) else it }
                    ?: stringResource(R.string.not_set),
                leading = { IconTile(Icons.Wifi, tone = TileTone.Kind(0)) },
            )
            RowDivider()
            ListRow(
                headline = stringResource(R.string.row_away),
                supporting = f.awayHost?.let { if (state.where == Where.AWAY) stringResource(R.string.settings_using_now, it) else it }
                    ?: stringResource(R.string.away_not_set),
                leading = { IconTile(Icons.Tailscale, tone = TileTone.Kind(0)) },
            )
            RowDivider()
            ListRow(
                headline = stringResource(R.string.settings_connection),
                supporting = when (val c = state.check) {
                    ConnectionCheck.Checking -> stringResource(R.string.checking)
                    is ConnectionCheck.Ok -> stringResource(
                        when (c.where) {
                            Where.HOME -> R.string.connection_home
                            Where.AWAY -> R.string.connection_away
                            null -> R.string.connection_ok
                        },
                    )
                    is ConnectionCheck.Failed -> stringResource(R.string.connection_failed)
                },
                leading = { IconTile(Icons.Server, tone = TileTone.Kind(0)) },
                trailing = {
                    if (state.check == ConnectionCheck.Checking) {
                        CircularProgressIndicator(Modifier.padding(4.dp), strokeWidth = 2.dp)
                    } else {
                        OutlinedButton(onClick = actions::check, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.settings_check)) }
                    }
                },
            )
        }
        val c = state.check
        if (c is ConnectionCheck.Failed) {
            val fix = if (c.error.fix == ConnectFix.OPEN_TAILSCALE) ConnectFix.OPEN_TAILSCALE else ConnectFix.TRY_AGAIN
            NoticeCard(
                title = Texts.connectError(c.error),
                icon = Icons.WifiOff,
                tone = Tone.PROBLEM,
                actionLabel = stringResource(Texts.connectFix(fix)),
                onAction = { if (fix == ConnectFix.OPEN_TAILSCALE) actions.openTailscale() else actions.check() },
            )
        }
    }
}

@Composable
private fun TrackingSection(state: SettingsState, onNudge: () -> Unit) {
    Rows(label = stringResource(R.string.settings_tracking)) {
        ListRow(
            headline = stringResource(R.string.settings_nudge),
            supporting = nudgeLabel((state.nudgeMs / 60_000).toInt()),
            leading = { IconTile(Icons.Timer, tone = TileTone.Kind(1)) },
            onClick = onNudge,
        )
        RowDivider()
        ListRow(
            headline = stringResource(R.string.settings_battery_saving),
            supporting = stringResource(R.string.settings_battery_saving_body),
            leading = { IconTile(Icons.BatterySaving, tone = TileTone.Kind(1)) },
        )
    }
}

@Composable
private fun SendingSection(state: SettingsState, actions: SettingsActions) {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        SendingRows(state, actions)
        // Another server's shifts: connecting to it is "Connect to a different server" (asks first).
        OtherServerCard(state.otherServer, onConnect = actions::disconnect, onDelete = actions::deleteOtherServer)
    }
}

@Composable
private fun SendingRows(state: SettingsState, actions: SettingsActions) {
    Rows(label = stringResource(R.string.settings_sending)) {
        val waiting = state.unsentShifts > 0 || state.unsentFixes > 0
        ListRow(
            headline = stringResource(if (waiting) R.string.settings_waiting else R.string.sync_all_sent),
            supporting = if (waiting) {
                listOf(
                    pluralStringResource(R.plurals.sync_unsent_shifts, state.unsentShifts, state.unsentShifts),
                    pluralStringResource(R.plurals.sync_unsent_points, state.unsentFixes.coerceAtMost(Int.MAX_VALUE.toLong()).toInt(), state.unsentFixes),
                ).joinToString(" · ")
            } else {
                null
            },
            leading = { IconTile(if (waiting) Icons.Send else Icons.CheckCircle, tone = TileTone.Kind(2)) },
            trailing = {
                if (state.sending) {
                    CircularProgressIndicator(Modifier.padding(4.dp), strokeWidth = 2.dp)
                } else if (waiting) {
                    OutlinedButton(onClick = actions::sendNow, modifier = Modifier.heightIn(min = 48.dp)) { Text(stringResource(R.string.fix_send_now)) }
                }
            },
        )
    }
}

/** Units and formats come from the server's settings; they are changed on the web. */
@Composable
private fun UnitsSection(state: SettingsState) {
    val d = state.display
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Rows(label = stringResource(R.string.settings_units)) {
            ListRow(stringResource(R.string.units_distance), supporting = stringResource(if (d.unit == DistanceUnit.MI) R.string.units_miles else R.string.units_km), leading = { IconTile(Icons.Units, tone = TileTone.Kind(5)) })
            RowDivider()
            ListRow(stringResource(R.string.units_currency), supporting = d.currency, leading = { IconTile(Icons.Payments, tone = TileTone.Kind(5)) })
            RowDivider()
            ListRow(stringResource(R.string.units_timezone), supporting = d.timezone, leading = { IconTile(Icons.Globe, tone = TileTone.Kind(5)) })
            RowDivider()
            ListRow(stringResource(R.string.units_time_format), supporting = stringResource(if (d.timeFormat == TimeFormat.H12) R.string.units_12h else R.string.units_24h), leading = { IconTile(Icons.Time, tone = TileTone.Kind(5)) })
            RowDivider()
            ListRow(stringResource(R.string.units_week_start), supporting = stringResource(if (d.weekStart == 0) R.string.units_sunday else R.string.units_monday), leading = { IconTile(Icons.Shifts, tone = TileTone.Kind(5)) })
            if (d.country.isNotBlank()) {
                RowDivider()
                ListRow(stringResource(R.string.row_country), supporting = Countries.name(d.country), leading = { IconTile(Icons.Flag, tone = TileTone.Kind(5)) })
            }
        }
        Text(
            stringResource(R.string.units_on_web),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 16.dp),
        )
    }
}

@Composable
private fun AppUpdateRow(update: AppUpdateState, actions: SettingsActions) {
    val sourceText: @Composable (ReleaseSource) -> String = { source ->
        stringResource(if (source == ReleaseSource.SERVER) R.string.update_source_server else R.string.update_source_github)
    }
    when (update) {
        AppUpdateState.Idle -> ListRow(
            headline = stringResource(R.string.settings_app_update),
            supporting = stringResource(R.string.update_check_body),
            leading = { IconTile(Icons.Download) },
            trailing = {
                OutlinedButton(onClick = actions::checkUpdate, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(stringResource(R.string.update_check_button))
                }
            },
        )
        AppUpdateState.Checking -> ListRow(
            headline = stringResource(R.string.settings_app_update),
            supporting = stringResource(R.string.update_checking),
            leading = { IconTile(Icons.Refresh) },
            trailing = { CircularProgressIndicator(Modifier.padding(4.dp), strokeWidth = 2.dp) },
        )
        AppUpdateState.UpToDate -> ListRow(
            headline = stringResource(R.string.settings_app_update),
            supporting = stringResource(R.string.update_up_to_date),
            leading = { IconTile(Icons.CheckCircle) },
            trailing = {
                OutlinedButton(onClick = actions::checkUpdate, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(stringResource(R.string.update_check_button))
                }
            },
        )
        is AppUpdateState.Available -> {
            val info = update.update
            val meta = listOfNotNull(info.sizeBytes?.let(::formatUpdateSize), sourceText(info.source)).joinToString(" · ")
            ListRow(
                headline = stringResource(R.string.update_available_title, info.version),
                supporting = meta,
                leading = { IconTile(Icons.Download) },
                trailing = {
                    OutlinedButton(onClick = actions::startUpdate, modifier = Modifier.heightIn(min = 48.dp)) {
                        Text(stringResource(R.string.update_action_update))
                    }
                },
            )
        }
        is AppUpdateState.Downloading -> {
            val info = update.update
            val total = update.totalBytes?.takeIf { it > 0 }
            val fraction = total?.let { (update.downloadedBytes.toFloat() / it.toFloat()).coerceIn(0f, 1f) }
            val headline = if (fraction != null) {
                stringResource(R.string.update_downloading_percent, info.version, (fraction * 100f).toInt())
            } else {
                stringResource(R.string.update_downloading, info.version)
            }
            Column(Modifier.fillMaxWidth()) {
                ListRow(
                    headline = headline,
                    supporting = sourceText(info.source),
                    leading = { IconTile(Icons.Download) },
                    trailing = {
                        TextButton(onClick = actions::cancelUpdateDownload, modifier = Modifier.heightIn(min = 48.dp)) {
                            Text(stringResource(R.string.cancel))
                        }
                    },
                )
                val barModifier = Modifier.fillMaxWidth().padding(start = 72.dp, end = 16.dp, bottom = 12.dp)
                if (fraction != null) {
                    LinearProgressIndicator(progress = { fraction }, modifier = barModifier)
                } else {
                    LinearProgressIndicator(modifier = barModifier)
                }
            }
        }
        is AppUpdateState.NeedsInstallPermission -> ListRow(
            headline = stringResource(R.string.update_ready_title, update.update.version),
            supporting = stringResource(R.string.update_needs_permission),
            leading = { IconTile(Icons.Download) },
            trailing = {
                OutlinedButton(onClick = actions::allowInstallPermission, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(stringResource(R.string.update_action_allow))
                }
            },
        )
        is AppUpdateState.ReadyToInstall -> ListRow(
            headline = stringResource(R.string.update_ready_title, update.update.version),
            supporting = stringResource(R.string.update_ready_body),
            leading = { IconTile(Icons.Download) },
            trailing = {
                OutlinedButton(onClick = actions::installUpdate, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text(stringResource(R.string.update_action_install))
                }
            },
        )
        is AppUpdateState.Failed -> {
            val info = update.update
            val headline = if (info != null) {
                stringResource(R.string.update_available_title, info.version)
            } else {
                stringResource(R.string.settings_app_update)
            }
            val supporting = if (info != null) {
                listOfNotNull(info.sizeBytes?.let(::formatUpdateSize), sourceText(info.source)).joinToString(" · ")
            } else {
                stringResource(R.string.update_check_body)
            }
            ListRow(
                headline = headline,
                supporting = supporting,
                leading = { IconTile(Icons.Download) },
                trailing = {
                    OutlinedButton(
                        onClick = if (info != null) actions::startUpdate else actions::checkUpdate,
                        modifier = Modifier.heightIn(min = 48.dp),
                    ) {
                        Text(stringResource(if (info != null) R.string.update_action_update else R.string.update_check_button))
                    }
                },
            )
        }
    }
}

@Composable
private fun HelpSection(actions: SettingsActions) {
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Rows(label = stringResource(R.string.settings_help)) {
            listOf(
                HelpLinks.Page.GETTING_STARTED to R.string.help_getting_started,
                HelpLinks.Page.PHONES to R.string.help_phones,
                HelpLinks.Page.TROUBLESHOOTING to R.string.help_troubleshooting,
                HelpLinks.Page.INDEX to R.string.help_index,
            ).forEachIndexed { i, (page, label) ->
                if (i > 0) RowDivider()
                ListRow(
                    headline = stringResource(label),
                    leading = { IconTile(Icons.Help, tone = TileTone.Kind(6)) },
                    trailing = { Icon(Icons.OpenInNew, null) },
                    onClick = { actions.openHelp(page) },
                )
            }
        }
        Text(
            stringResource(R.string.help_note),
            style = MaterialTheme.typography.bodySmall,
            color = MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 16.dp),
        )
    }
}

/** A Material choice dialog: one radio per choice, chosen at a tap. */
@Composable
private fun <T> ChoiceDialog(
    title: String,
    text: String?,
    choices: List<T>,
    selected: T,
    label: @Composable (T) -> String,
    onPick: (T) -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = MaterialTheme.surfaces.popover,
        title = { Text(title) },
        text = {
            Column {
                if (text != null) Text(text, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(bottom = 8.dp))
                Column(Modifier.selectableGroup()) {
                    choices.forEach { c ->
                        Row(
                            Modifier.fillMaxWidth().heightIn(min = 48.dp).selectable(selected = c == selected, role = Role.RadioButton, onClick = { onPick(c) }),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            RadioButton(selected = c == selected, onClick = null)
                            Text(label(c), style = MaterialTheme.typography.bodyLarge, modifier = Modifier.padding(start = 16.dp))
                        }
                    }
                }
            }
        },
        confirmButton = {},
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) } },
    )
}
