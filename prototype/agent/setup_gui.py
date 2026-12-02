"""Branded graphical first-run setup for WatchLog on Windows.

Customer path:
Welcome -> Site Code -> Find Recorder -> Recorder Login -> Camera Check ->
Connect -> Ready.

A site with several recorders repeats Find Recorder -> Recorder Login -> Camera
Check for each one ("Add another recorder" on the camera step) before Connect;
every recorder is signed in to with its own login and gets its own name.

All network/recorder work runs off the Qt UI thread. Detailed diagnostic output
is redirected to ProgramData; the customer sees concise actionable messages.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import time
from pathlib import Path

# Release performance gate (tools/release_perf_gate.py): with WATCHLOG_UI_TIMING_PATH set, the
# start-up phases are written there as wall-clock times, so the gate can tell one-file unpack,
# Qt import, window construction and the first visible window apart. Unset: nothing is written.
_TIMING_PATH = os.environ.get("WATCHLOG_UI_TIMING_PATH")
_PHASES: dict[str, float] = {"python_start": time.time()}


def _mark(phase: str) -> None:
    if not _TIMING_PATH or phase in _PHASES:
        return
    _PHASES[phase] = time.time()
    try:
        Path(_TIMING_PATH).write_text(
            json.dumps({"schema": "watchlog.ui_timing.v1", "phases": _PHASES}), encoding="utf-8")
    except OSError:
        pass                    # timing is a release-gate aid, never a reason to fail setup

# A PyInstaller --windowed process has no console streams. Existing recorder
# libraries use print() for diagnostics, so give them a local file instead of
# letting a diagnostic print crash the GUI.
_LOG_HANDLE = None
if os.name == "nt":
    # Guarded: this runs at IMPORT, before any handler exists. A locked or unwritable
    # setup.log (Defender, a support-bundle read, a full disk) would raise here and kill a
    # --windowed build with NO window and no message -- the customer sees the installer do
    # nothing at all. Fall back to temp, then to leaving stdio alone.
    for _candidate in (Path(os.environ.get("PROGRAMDATA", r"C:\ProgramData")) / "WatchLog",
                       Path(tempfile.gettempdir())):
        try:
            _candidate.mkdir(parents=True, exist_ok=True)
            _LOG_HANDLE = (_candidate / "setup.log").open("a", encoding="utf-8", buffering=1)
            sys.stdout = _LOG_HANDLE
            sys.stderr = _LOG_HANDLE
            break
        except Exception:  # noqa: BLE001 - logging may never prevent setup from running
            _LOG_HANDLE = None

# A native crash ("WatchLog Setup has stopped working", HASCO 5.1.6) leaves no Python
# traceback. faulthandler writes every thread's stack to setup.log when it happens.
if _LOG_HANDLE is not None:
    try:
        import faulthandler
        faulthandler.enable(file=_LOG_HANDLE, all_threads=True)
    except Exception:  # noqa: BLE001
        pass

from PySide6.QtCore import QObject, QRunnable, Qt, QThreadPool, QTimer, Signal
from PySide6.QtGui import QCloseEvent, QIcon
from PySide6.QtWidgets import (
    QApplication, QComboBox, QDialog, QFileDialog, QFrame, QHBoxLayout, QLabel,
    QInputDialog, QLineEdit, QListWidget, QListWidgetItem, QMainWindow,
    QMessageBox, QProgressBar, QPushButton, QStackedWidget, QTableWidget,
    QTableWidgetItem, QVBoxLayout, QWidget, QHeaderView,
)

_mark("qt_imported")

import credential_store
import recorder_registry
import recorder_runtime
import setup_backend as backend
from status_controller import StatusController

_mark("backend_imported")

ICE = "#72D4FF"
BLUE = "#1748D3"
VIOLET = "#5B21FF"
NAVY = "#07111F"
PANEL = "#0D1A2A"
TEXT = "#F7FAFF"
MUTED = "#A9B6C7"
BORDER = "#203047"

STYLE = f"""
QWidget {{ background:{NAVY}; color:{TEXT}; font-family:'Segoe UI'; font-size:14px; }}
QLabel {{ background:transparent; }}
QLabel#brand {{ font-size:22px; font-weight:700; }}
QLabel#title {{ font-size:30px; font-weight:700; }}
QLabel#eyebrow {{ color:{ICE}; font-size:12px; font-weight:700; }}
QLabel#muted {{ color:{MUTED}; }}
QFrame#card {{ background:{PANEL}; border:1px solid {BORDER}; border-radius:14px; }}
QLineEdit, QComboBox, QListWidget, QTableWidget {{ background:#0A1624; border:1px solid {BORDER}; border-radius:8px; padding:10px; selection-background-color:{BLUE}; }}
QLineEdit:focus, QComboBox:focus, QListWidget:focus {{ border:1px solid {ICE}; }}
QPushButton {{ background:{BLUE}; border:0; border-radius:8px; padding:11px 18px; font-weight:600; }}
QPushButton:hover {{ background:#235AE4; }}
QPushButton:disabled {{ background:#243247; color:#6F7E91; }}
QPushButton#secondary {{ background:#122238; border:1px solid {BORDER}; }}
QPushButton#ghost {{ background:transparent; color:{MUTED}; }}
QProgressBar {{ border:0; border-radius:4px; background:#142237; height:8px; text-align:center; color:transparent; }}
QProgressBar::chunk {{ border-radius:4px; background:{VIOLET}; }}
QHeaderView::section {{ background:#101E30; color:{MUTED}; padding:8px; border:0; border-bottom:1px solid {BORDER}; }}
QTableWidget {{ gridline-color:{BORDER}; }}
"""


class WorkerSignals(QObject):
    finished = Signal(object)
    failed = Signal(str)
    progress = Signal(str)


class Worker(QRunnable):
    def __init__(self, fn, *args, **kwargs):
        super().__init__()
        self.fn = fn
        self.args = args
        self.kwargs = kwargs
        self.signals = WorkerSignals()

    def run(self):
        try:
            kwargs = dict(self.kwargs)
            kwargs["progress"] = self.signals.progress.emit
            result = self.fn(*self.args, **kwargs)
            self.signals.finished.emit(result)
        except Exception as exc:  # customer-safe conversion happens in backend
            self.signals.failed.emit(str(exc) or "WatchLog setup could not complete this step.")


def label(text: str, object_name: str = "") -> QLabel:
    widget = QLabel(text)
    if object_name:
        widget.setObjectName(object_name)
    widget.setWordWrap(True)
    return widget


def card_layout() -> tuple[QFrame, QVBoxLayout]:
    frame = QFrame()
    frame.setObjectName("card")
    layout = QVBoxLayout(frame)
    layout.setContentsMargins(22, 20, 22, 20)
    layout.setSpacing(12)
    return frame, layout


class SetupWindow(QMainWindow):
    STEPS = ["Welcome", "Site Code", "Recorder", "Login", "Cameras", "Connecting", "Ready"]

    def __init__(self, config_path: Path, *, installer_child: bool = False,
                 manage_recorders: bool = False):
        super().__init__()
        self.config_path = config_path
        self.manage_recorders = bool(manage_recorders)
        # NSIS waits synchronously for this process. A successful setup therefore
        # MUST terminate itself; showing Ready forever leaves the parent installer
        # apparently stuck even though WatchLog is already connected.
        self.installer_child = bool(installer_child)
        self.public = backend.read_public_defaults(config_path)
        self.pool = QThreadPool.globalInstance()
        self.exit_code = 1
        self.site_connected = bool(self.manage_recorders)  # existing site is already installed
        self.recorder_address = "" if self.manage_recorders else self.public.get("nvr_url", "")
        self.recorder_user = ("admin" if self.manage_recorders
                              else self.public.get("nvr_username", "admin"))
        self.recorder_password = ""
        self.recorder_result = None
        self.recorder_hint = None
        self._discovered = {}
        # First install only: recorders already confirmed on the camera step, in
        # order. The first one is the site's primary; the one on screen is not here yet.
        self.install_recorders: list[dict] = []
        self.final_result = None
        self._busy = False
        # A running background Agent is paused for this Setup run (resumed if it ends unfinished).
        self._agent_paused = False
        # Worker generation lets the UI abandon a timed-out recorder login safely.
        # A late result from the abandoned thread is ignored instead of jumping pages
        # minutes later after the technician has retried.
        self._worker_seq = 0
        self._active_worker = 0

        self.setWindowTitle("WatchLog Setup")
        self.setMinimumSize(900, 630)
        self.resize(980, 680)
        self.setStyleSheet(STYLE)
        icon = self._asset("setup.ico")
        if icon.exists():
            self.setWindowIcon(QIcon(str(icon)))

        root = QWidget()
        self.setCentralWidget(root)
        outer = QHBoxLayout(root)
        outer.setContentsMargins(0, 0, 0, 0)
        outer.setSpacing(0)

        side = QFrame()
        side.setFixedWidth(230)
        side.setStyleSheet("QFrame{background:#081522;border-right:1px solid #18283C;}")
        sl = QVBoxLayout(side)
        sl.setContentsMargins(26, 28, 20, 24)
        sl.addWidget(label("W  WatchLog", "brand"))
        sl.addWidget(label(
            "MANAGE RECORDERS" if self.manage_recorders else "SITE CONNECTION SETUP",
            "eyebrow"))
        sl.addSpacing(24)
        self.step_labels = []
        for i, name in enumerate(self.STEPS):
            item = QLabel(f"{i + 1:02d}   {name}")
            item.setStyleSheet(f"color:{MUTED};padding:8px 0;font-size:13px;")
            self.step_labels.append(item)
            sl.addWidget(item)
        sl.addStretch(1)
        sl.addWidget(label("Recorder credentials stay on this PC. WatchLog connects outward only.", "muted"))
        outer.addWidget(side)

        body = QWidget()
        bl = QVBoxLayout(body)
        bl.setContentsMargins(42, 34, 42, 28)
        self.status = label("", "muted")
        self.status.setMinimumHeight(22)
        self.stack = QStackedWidget()
        self._build_pages()
        bl.addWidget(self.stack, 1)
        bl.addWidget(self.status)
        outer.addWidget(body, 1)
        if self.manage_recorders:
            self.go(2)
            QTimer.singleShot(0, self.search_recorders)
        else:
            self.go(0)

    def _asset(self, name: str) -> Path:
        if getattr(sys, "frozen", False):
            return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent)) / name
        return Path(__file__).resolve().parent.parent / "installer" / name

    def _page(self, eyebrow: str, title: str, body: str):
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(14)
        layout.addWidget(label(eyebrow.upper(), "eyebrow"))
        layout.addWidget(label(title, "title"))
        layout.addWidget(label(body, "muted"))
        layout.addSpacing(8)
        return page, layout

    def _nav(self, layout, back=None, primary="Continue", action=None, back_attr=None):
        row = QHBoxLayout()
        if back is not None:
            b = QPushButton("Back")
            b.setObjectName("secondary")
            b.clicked.connect(lambda: self.go(back))
            if back_attr:
                setattr(self, back_attr, b)
            row.addWidget(b)
        row.addStretch(1)
        cancel = QPushButton("Cancel")
        cancel.setObjectName("ghost")
        cancel.clicked.connect(self.cancel)
        row.addWidget(cancel)
        p = QPushButton(primary)
        if action:
            p.clicked.connect(action)
        row.addWidget(p)
        layout.addStretch(1)
        layout.addLayout(row)
        return p

    def _build_pages(self):
        # Welcome
        page, l = self._page("Welcome", "Connect this site to WatchLog",
            "WatchLog connects securely to the CCTV recorder already installed at this site. No port forwarding, inbound firewall changes or replacement cameras are required.")
        c, cl = card_layout()
        for text in ["✓  Recorder stays on your local network",
                     "✓  Recorder password is protected on this Windows PC",
                     "✓  Existing CCTV recording continues normally",
                     "✓  Only WatchLog business events and approved stills sync outward"]:
            cl.addWidget(label(text))
        l.addWidget(c)
        self._nav(l, None, "Get Started", lambda: self.go(1))
        self.stack.addWidget(page)

        # Code
        page, l = self._page("WatchLog site", "Enter your WatchLog site code",
            "Find this one-time code in WatchLog under Settings → Sites & Setup. It identifies which site this PC belongs to.")
        c, cl = card_layout()
        cl.addWidget(label("SITE CODE", "eyebrow"))
        # Only pre-fill a real WatchLog code. A stale/garbage enrollment_code
        # left in watchlog.ini (e.g. carried across an upgrade) must not
        # pre-populate the field and confuse the operator.
        prefill = self.public.get("enrollment_code", "").strip()
        if not prefill.upper().startswith("WL-"):
            prefill = ""
        self.code_edit = QLineEdit(prefill)
        self.code_edit.setPlaceholderText("WL-XXXX-XXXX")
        self.code_edit.setMinimumHeight(44)
        cl.addWidget(self.code_edit)
        cl.addWidget(label("The code is verified during the secure connection step and is never used as your recorder password.", "muted"))
        l.addWidget(c)
        self._nav(l, 0, "Continue", self.code_continue)
        self.stack.addWidget(page)

        # Recorder discovery
        page, l = self._page("Recorder", "Find your CCTV recorder",
            "WatchLog searches only this local network. If automatic discovery misses the recorder, enter its local IP address manually.")
        c, cl = card_layout()
        row = QHBoxLayout()
        self.search_btn = QPushButton("Search Network")
        self.search_btn.clicked.connect(self.search_recorders)
        row.addWidget(self.search_btn)
        row.addStretch(1)
        # First install, after "Add another recorder": return to the recorders already
        # chosen without connecting a further one (offline, wrong password, mis-click).
        self.back_to_cameras_btn = QPushButton("Back to cameras")
        self.back_to_cameras_btn.setObjectName("secondary")
        self.back_to_cameras_btn.clicked.connect(self.return_to_cameras)
        self.back_to_cameras_btn.hide()
        row.addWidget(self.back_to_cameras_btn)
        cl.addLayout(row)
        self.discovery_status = label("", "muted")
        self.discovery_status.hide()
        cl.addWidget(self.discovery_status)
        self.discovery_progress = QProgressBar()
        self.discovery_progress.setRange(0, 0)
        self.discovery_progress.setTextVisible(False)
        self.discovery_progress.hide()
        cl.addWidget(self.discovery_progress)
        self.recorder_list = QListWidget()
        self.recorder_list.setMinimumHeight(150)
        self.recorder_list.itemSelectionChanged.connect(self.recorder_selected)
        # Direct mouse intent must populate the address even if Qt's selection/current
        # bookkeeping arrives in a different order on a particular Windows/Qt build.
        self.recorder_list.itemClicked.connect(self.recorder_item_clicked)
        cl.addWidget(self.recorder_list)
        cl.addWidget(label("OR ENTER THE LOCAL ADDRESS", "eyebrow"))
        self.manual_ip = QLineEdit(self.recorder_address)
        self.manual_ip.setPlaceholderText("192.168.1.108")
        manual_row = QHBoxLayout()
        manual_row.addWidget(self.manual_ip, 1)
        self.manual_use = QPushButton("Use this IP")
        self.manual_use.setObjectName("secondary")
        self.manual_use.clicked.connect(self.recorder_continue)
        manual_row.addWidget(self.manual_use)
        cl.addLayout(manual_row)
        cl.addWidget(label(
            "You can use the recorder IP immediately; automatic search may continue in the background.",
            "muted"))
        l.addWidget(c)
        self.recorder_next = self._nav(
            l, 1, "Continue", self.recorder_continue, back_attr="recorder_back")
        self.stack.addWidget(page)

        # Login
        page, l = self._page("Recorder login", "Sign in to your recorder",
            "Use the recorder's own account. WatchLog verifies it locally and does not send the password to WatchLog.")
        c, cl = card_layout()
        self.selected_recorder = label("Recorder: —", "muted")
        cl.addWidget(self.selected_recorder)
        cl.addWidget(label("USERNAME", "eyebrow"))
        self.user_edit = QLineEdit(self.recorder_user)
        cl.addWidget(self.user_edit)
        cl.addWidget(label("PASSWORD", "eyebrow"))
        self.password_edit = QLineEdit()
        self.password_edit.setEchoMode(QLineEdit.Password)
        cl.addWidget(self.password_edit)
        cl.addWidget(label("Your recorder password is protected securely on this PC after setup succeeds.", "muted"))
        self.login_error = label("", "muted")
        self.login_error.setWordWrap(True)
        cl.addWidget(self.login_error)
        self.login_progress = QProgressBar()
        self.login_progress.setRange(0, 0)
        self.login_progress.setTextVisible(False)
        self.login_progress.hide()
        cl.addWidget(self.login_progress)
        self.login_back_to_cameras_btn = QPushButton("Back to cameras without this recorder")
        self.login_back_to_cameras_btn.setObjectName("secondary")
        self.login_back_to_cameras_btn.clicked.connect(self.return_to_cameras)
        self.login_back_to_cameras_btn.hide()
        cl.addWidget(self.login_back_to_cameras_btn)
        l.addWidget(c)
        self.login_next = self._nav(l, 2, "Test Connection", self.test_connection)
        self.stack.addWidget(page)

        # Cameras — connectivity proof only. Naming/purpose/analytics belong in the portal.
        page, l = self._page("Camera check", "Confirm the recorder channels",
            "WatchLog has signed in to the recorder and read its camera inventory. Camera naming, purpose and analytics configuration are done later in the WatchLog portal.")
        c, cl = card_layout()
        self.recorder_summary = label("", "muted")
        cl.addWidget(self.recorder_summary)
        self.recorder_name_label = label("RECORDER NAME", "eyebrow")
        cl.addWidget(self.recorder_name_label)
        self.recorder_name_edit = QLineEdit(backend.default_recorder_name(0))
        self.recorder_name_edit.setMaxLength(80)
        self.recorder_name_edit.textChanged.connect(lambda _text: self.populate_cameras())
        cl.addWidget(self.recorder_name_edit)
        self.recorder_name_label.setVisible(not self.manage_recorders)
        self.recorder_name_edit.setVisible(not self.manage_recorders)
        # Cameras of every recorder in this installation, grouped by recorder:
        # two recorders may both have a channel 1.
        self.camera_table = QTableWidget(0, 3)
        self.camera_table.setHorizontalHeaderLabels(["Recorder", "Channel", "Recorder camera name"])
        self.camera_table.horizontalHeader().setSectionResizeMode(0, QHeaderView.ResizeToContents)
        self.camera_table.horizontalHeader().setSectionResizeMode(1, QHeaderView.ResizeToContents)
        self.camera_table.horizontalHeader().setSectionResizeMode(2, QHeaderView.Stretch)
        self.camera_table.setMinimumHeight(200)
        cl.addWidget(self.camera_table)
        cl.addWidget(label(
            "All discovered channels are connected by default. You can rename, ignore or assign camera purposes from the portal after setup.",
            "muted"))
        more = QHBoxLayout()
        self.add_another_btn = QPushButton("Add another recorder")
        self.add_another_btn.setObjectName("secondary")
        self.add_another_btn.clicked.connect(self.add_install_recorder)
        # Reachable during the FIRST install, installer-child or not. A post-install
        # add (Manage Recorders) activates each recorder on its own instead.
        self.add_another_btn.setVisible(not self.manage_recorders)
        more.addWidget(self.add_another_btn)
        more.addWidget(label("Connect each recorder at this site in the same installation.",
                             "muted"), 1)
        cl.addLayout(more)
        # The recorders in this installation (shown once there is more than one), so a
        # recorder chosen by mistake can be taken out again before Connect.
        self.install_list = QListWidget()
        self.install_list.setMaximumHeight(90)
        self.install_list.hide()
        cl.addWidget(self.install_list)
        self.remove_recorder_btn = QPushButton("Remove selected recorder")
        self.remove_recorder_btn.setObjectName("secondary")
        self.remove_recorder_btn.clicked.connect(self.remove_install_recorder)
        self.remove_recorder_btn.hide()
        cl.addWidget(self.remove_recorder_btn)
        self.cameras_error = label("", "muted")
        self.cameras_error.setWordWrap(True)
        cl.addWidget(self.cameras_error)
        l.addWidget(c)
        self._nav(l, 3, "Connect WatchLog", self.begin_finalize)
        self.stack.addWidget(page)

        # Connecting
        page, l = self._page("Connecting", "Connecting this site to WatchLog",
            "These are real setup checks. WatchLog will not mark the installation complete if a required step fails.")
        c, cl = card_layout()
        self.progress_bar = QProgressBar()
        self.progress_bar.setRange(0, 0)
        cl.addWidget(self.progress_bar)
        self.progress_label = label("Preparing…")
        cl.addWidget(self.progress_label)
        self.connect_error = label("", "muted")
        cl.addWidget(self.connect_error)
        actions = QHBoxLayout()
        self.retry_btn = QPushButton("Retry")
        self.retry_btn.setObjectName("secondary")
        self.retry_btn.clicked.connect(self.begin_finalize)
        self.retry_btn.hide()
        actions.addWidget(self.retry_btn)
        # Actions available when WatchLog could NOT verify the installation (fail-closed, P1.1).
        self.incomplete_status_btn = QPushButton("Open Site Status")
        self.incomplete_status_btn.setObjectName("secondary")
        self.incomplete_status_btn.clicked.connect(self.open_site_status)
        self.incomplete_status_btn.hide()
        actions.addWidget(self.incomplete_status_btn)
        self.incomplete_bundle_btn = QPushButton("Export Support Bundle")
        self.incomplete_bundle_btn.setObjectName("secondary")
        self.incomplete_bundle_btn.clicked.connect(self.export_support_bundle_action)
        self.incomplete_bundle_btn.hide()
        actions.addWidget(self.incomplete_bundle_btn)
        self.incomplete_exit_btn = QPushButton("Exit")
        self.incomplete_exit_btn.setObjectName("ghost")
        self.incomplete_exit_btn.clicked.connect(self.cancel)
        self.incomplete_exit_btn.hide()
        actions.addWidget(self.incomplete_exit_btn)
        actions.addStretch(1)
        cl.addLayout(actions)
        l.addWidget(c)
        l.addStretch(1)
        self.stack.addWidget(page)

        # Success
        page, l = self._page("Ready", "WatchLog is ready",
            "This WatchLog connection is ready and will run securely in the background when setup closes.")
        c, cl = card_layout()
        self.success_summary = label("")
        cl.addWidget(self.success_summary)
        cl.addWidget(label("You can now return to the WatchLog portal. The Site Connector will keep the recorder connection, camera health, events and evidence services online automatically.", "muted"))
        l.addWidget(c)
        row = QHBoxLayout()
        row.addStretch(1)
        open_status = QPushButton("Open Site Status")
        open_status.setObjectName("secondary")
        open_status.clicked.connect(self.open_site_status)
        row.addWidget(open_status)
        self.add_recorder_btn = QPushButton("Add another recorder")
        self.add_recorder_btn.setObjectName("secondary")
        self.add_recorder_btn.clicked.connect(self.begin_add_another_recorder)
        self.add_recorder_btn.setVisible(self.manage_recorders and not self.installer_child)
        row.addWidget(self.add_recorder_btn)
        finish = QPushButton("Finish")
        finish.clicked.connect(self.finish)
        row.addWidget(finish)
        l.addStretch(1)
        l.addLayout(row)
        self.stack.addWidget(page)

    def go(self, index: int):
        self.stack.setCurrentIndex(index)
        for i, item in enumerate(self.step_labels):
            if i < index:
                item.setStyleSheet(f"color:{ICE};padding:8px 0;font-size:13px;")
            elif i == index:
                item.setStyleSheet(f"color:{TEXT};padding:8px 0;font-size:13px;font-weight:700;")
            else:
                item.setStyleSheet(f"color:{MUTED};padding:8px 0;font-size:13px;")
        self.status.setText("")
        self._refresh_install_controls()

    def _refresh_install_controls(self):
        """First install: show the ways back to, and out of, the recorders already chosen."""
        chosen = bool(self.install_recorders) and not self.manage_recorders
        self.back_to_cameras_btn.setVisible(chosen)
        self.login_back_to_cameras_btn.setVisible(chosen)
        entries = [] if self.manage_recorders else self._install_entries()
        several = len(entries) > 1
        current = self.install_list.currentItem()
        keep = current.data(Qt.UserRole) if current is not None else None
        self.install_list.clear()
        for index, entry in enumerate(entries):
            cameras = len((entry.get("verified_recorder") or {}).get("channels") or [])
            item = QListWidgetItem(f"{entry['display_name']}   •   {cameras} camera(s)")
            item.setData(Qt.UserRole, index)
            self.install_list.addItem(item)
        if keep is not None and int(keep) < len(entries):
            self.install_list.setCurrentRow(int(keep))
        self.install_list.setVisible(several)
        self.remove_recorder_btn.setVisible(several)

    def set_busy(self, busy: bool, message: str = ""):
        self._busy = busy
        self.status.setText(message)
        self.search_btn.setEnabled(not busy)
        # Build 37 left Recorder/Continue enabled while discovery was still running.
        # That allowed the operator to race the worker and validate an empty/stale
        # address. Treat discovery as a real busy state in the UI.
        self.recorder_next.setEnabled(not busy)
        self.login_next.setEnabled(not busy)

    def run_worker(self, fn, args, on_success, busy_message: str,
                   timeout_ms: int | None = None, timeout_message: str | None = None,
                   **kwargs):
        self._worker_seq += 1
        token = self._worker_seq
        self._active_worker = token
        self.set_busy(True, busy_message)
        worker = Worker(fn, *args, **kwargs)
        worker.signals.progress.connect(
            lambda message, t=token: self._on_progress_if_current(t, message))
        worker.signals.finished.connect(
            lambda result, t=token: self._worker_ok_if_current(t, on_success, result))
        worker.signals.failed.connect(
            lambda message, t=token: self._worker_error_if_current(t, message))
        self.pool.start(worker)
        if timeout_ms:
            QTimer.singleShot(
                int(timeout_ms),
                lambda t=token, m=timeout_message: self._worker_timeout(
                    t, m or "This step took too long. Please try again.")
            )

    def _on_progress_if_current(self, token: int, message: str):
        if token != self._active_worker:
            return
        self._on_progress(message)

    def _worker_ok_if_current(self, token: int, callback, result):
        if token != self._active_worker:
            return
        self._active_worker = 0
        self.set_busy(False)
        callback(result)

    def _worker_error_if_current(self, token: int, message: str):
        if token != self._active_worker:
            return
        self._active_worker = 0
        self._worker_error(message)

    def _worker_timeout(self, token: int, message: str):
        if token != self._active_worker:
            return
        # We cannot safely kill an arbitrary Python thread, so abandon this generation
        # at the UI boundary. Every recorder HTTP/socket operation is separately bounded;
        # if that old worker returns later its token is stale and its signals are ignored.
        self._active_worker = 0
        self.set_busy(False)
        if self.stack.currentIndex() == 2:
            # Network discovery is optional. A timeout must never trap setup:
            # abandon this worker generation and leave manual IP immediately usable.
            self._set_discovery_loading(False)
            self.discovery_status.setText(message)
            self.discovery_status.show()
            self.status.setText(message)
            self.search_btn.setEnabled(True)
            self.manual_ip.setEnabled(True)
            self.manual_use.setEnabled(True)
        elif self.stack.currentIndex() == 3:
            # Recorder login is recoverable operator input. A timeout here must
            # never kill the whole installer, even in installer-child mode.
            self._set_login_loading(False)
            self.login_error.setText(message)
            self.status.setText(message)
            self.login_next.setEnabled(True)
        elif self.stack.currentIndex() == 5:
            # The timed-out step may already have connected the site and started the
            # Agent. A running Agent is a connected site: never report it as a failure.
            if backend.background_agent_running():
                self.site_connected = True
                self.final_result = {"connected": True, "agent_start": {
                    "started": True, "proven": False,
                    "detail": "background agent is running (its confirmation is still in progress)"}}
                self.agent_start = self.final_result["agent_start"]
                self.progress_bar.setRange(0, 1)
                self.progress_bar.setValue(1)
                self.progress_label.setText(
                    "WatchLog is connected and running in the background.")
                if self.installer_child:
                    self.finish()
                    return
                self.connect_error.setText("")
                return
            if self.installer_child:
                # Unlike a returned failure, the timed-out finalize_install thread may
                # still be writing credentials and the registry, and it cannot be
                # stopped. A Retry would run a second one beside it; ending the
                # installer-child process is the only clean stop.
                self._terminal_installer_failure(message)
                return
            self.progress_bar.setRange(0, 1)
            self.progress_bar.setValue(0)
            self.connect_error.setText(message)
            self.retry_btn.show()

    def _on_progress(self, message: str):
        """Surface live worker progress on the page doing the work."""
        self.status.setText(message)
        if self.stack.currentIndex() == 2:
            self.discovery_status.setText(message)
        elif self.stack.currentIndex() == 3:
            self.login_error.setText(message)
        elif self.stack.currentIndex() == 5:
            self.progress_label.setText(message)

    def _worker_error(self, message: str):
        self.set_busy(False)
        if self.stack.currentIndex() == 2:
            self._set_discovery_loading(False)
            QMessageBox.warning(self, "WatchLog Setup", message)
        elif self.stack.currentIndex() == 5:
            # Retryable in installer-child mode too: the worker has returned. Only
            # Exit/Cancel ends an installer child (non-zero; NSIS stops cleanly).
            self.progress_bar.setRange(0, 1)
            self.progress_bar.setValue(0)
            self.connect_error.setText(message)
            self.retry_btn.show()
            self.incomplete_bundle_btn.show()
            self.incomplete_exit_btn.show()
        elif self.stack.currentIndex() == 3:
            self._set_login_loading(False)
            self.login_error.setText(message)
            self.status.setText(message)
        else:
            QMessageBox.warning(self, "WatchLog Setup", message)

    def code_continue(self):
        code = self.code_edit.text().strip()
        if len(code) < 6:
            QMessageBox.warning(self, "WatchLog Setup", "Enter the site code shown in WatchLog Settings → Sites & Setup.")
            return
        self.go(2)
        if not self.recorder_list.count():
            self.search_recorders()

    def _set_discovery_loading(self, active: bool):
        """Show real scan activity and prevent overlapping Back/Continue searches."""
        self.discovery_progress.setVisible(active)
        self.discovery_status.setVisible(active)
        self.search_btn.setText("Searching…" if active else "Search Network")
        self.recorder_list.setEnabled(not active)
        # Build 74 trapped the operator behind a long network scan. Manual-IP is
        # an independent, deterministic connection path and must stay available.
        self.manual_ip.setEnabled(True)
        self.manual_use.setEnabled(True)
        self.recorder_next.setEnabled(not active)
        self.recorder_back.setEnabled(not active)
        if active:
            self.discovery_progress.setRange(0, 0)
            self.discovery_status.setText("Starting recorder discovery…")
        else:
            self.discovery_progress.setRange(0, 1)
            self.discovery_progress.setValue(1)

    def search_recorders(self):
        if self._busy:
            return
        self.recorder_list.clear()
        self._set_discovery_loading(True)
        self.run_worker(
            backend.discover_recorders, (), self.show_recorders,
            "Searching the local network…",
            known=([] if self.manage_recorders
                   else backend.known_recorder_addresses(self.public)),
            timeout_ms=40000,
            timeout_message=(
                "Automatic search reached its 40-second safety limit. "
                "Enter the recorder IP and click Use this IP, or retry Search Network."
            ),
        )

    def show_recorders(self, rows):
        self._set_discovery_loading(False)
        self._discovered = {row["ip"]: row for row in rows}
        # A recorder already added to this installation is not offered again.
        rows = [row for row in rows
                if backend.find_install_duplicate(self.install_recorders,
                                                  {"address": row["ip"]}) is None]
        if not rows:
            self.status.setText("No recorder answered automatically. Enter the recorder's IP address below "
                                "(on the recorder screen: Menu > Network, or on its sticker), then click Use this IP.")
            return
        for row in rows:
            text = f"{row['ip']}   {row.get('label') or 'Recorder'}"
            item = QListWidgetItem(text)
            item.setData(Qt.UserRole, row["ip"])
            self.recorder_list.addItem(item)

        # Field build 37 exposed a Qt selection mismatch: a single discovered row
        # could LOOK highlighted without itemSelectionChanged populating manual_ip.
        # For exactly one candidate, make it a real selection and mirror its address.
        # With multiple candidates, do NOT silently choose the first recorder.
        if len(rows) == 1:
            self.recorder_list.setCurrentRow(0)
            current = self.recorder_list.currentItem()
            if current:
                current.setSelected(True)
                self.manual_ip.setText(str(current.data(Qt.UserRole) or ""))

        recorder_word = "recorder" if len(rows) == 1 else "recorders"
        found = f"Found {len(rows)} possible {recorder_word}."
        if len(rows) > 1:
            found += (
                " Select one recorder to connect. Use Add another recorder on the camera "
                "step to connect the others to this same WatchLog site in this installation."
            )
        self.status.setText(found)

    def recorder_selected(self):
        items = self.recorder_list.selectedItems()
        if items:
            self.manual_ip.setText(str(items[0].data(Qt.UserRole) or ""))

    def recorder_item_clicked(self, item):
        if item is not None:
            self.manual_ip.setText(str(item.data(Qt.UserRole) or ""))

    def recorder_continue(self):
        address = self.manual_ip.text().strip()
        if not address:
            # Continue must follow what the installer visibly shows as selected,
            # even if Qt did not emit itemSelectionChanged.
            current = self.recorder_list.currentItem()
            if current:
                address = str(current.data(Qt.UserRole) or "").strip()
                if address:
                    self.manual_ip.setText(address)
        if not address:
            QMessageBox.warning(self, "WatchLog Setup", "Select a discovered recorder or enter its local IP address.")
            return

        # Manual IP is the deterministic escape hatch from automatic discovery.
        # We cannot kill a Python worker thread safely, so invalidate its generation;
        # any late result is ignored by the token checks already used for login timeouts.
        if self._busy and self.stack.currentIndex() == 2:
            self._worker_seq += 1
            self._active_worker = 0
            self.set_busy(False)
            self._set_discovery_loading(False)

        self.recorder_address = address
        row = self._discovered.get(address)
        self.recorder_hint = ({"ports": row.get("ports"),
                               "vendor_hint": row.get("vendor_hint"),
                               "source": row.get("source"),
                               "integration_state": row.get("integration_state"),
                               "preferred_web_port": row.get("preferred_web_port")} if row else None)
        detail = f"  ({row['label']})" if row and row.get("label") else ""
        self.selected_recorder.setText(f"Recorder: {address}{detail}")
        self.login_error.setText("")
        if row and row.get("vendor_hint") == "hikvision" and row.get("integration_state") == "unavailable":
            self.login_error.setText(
                "Hikvision recorder found, but its ISAPI integration service does not appear "
                "available. If the normal browser login works, enable ISAPI under the recorder's "
                "System Service / Integration settings, then retry."
            )
        self.go(3)

    def _set_login_loading(self, active: bool):
        self.login_progress.setVisible(active)
        self.login_next.setText("Testing…" if active else "Test Connection")
        if active:
            self.login_progress.setRange(0, 0)
        else:
            self.login_progress.setRange(0, 1)
            self.login_progress.setValue(1)

    def test_connection(self):
        address = self.recorder_address
        user = self.user_edit.text().strip()
        password = self.password_edit.text()
        if not user or not password:
            QMessageBox.warning(self, "WatchLog Setup", "Enter the recorder username and password.")
            return
        if self._busy:
            return
        self.login_error.setText("")
        self.recorder_user, self.recorder_password = user, password
        self._set_login_loading(True)
        # The backend normally finishes well before this. Keep 30 seconds as a last-resort
        # UI watchdog; Builds 70/71 cut this to 24/22 seconds and turned the Build-69
        # intermittent Dahua path into a repeatable false timeout.
        # One process may talk to the recorder at a time (HASCO, Hikvision DS-7608NI-Q1):
        # stop a running Agent before the first login test of this Setup run. Manage
        # Recorders tests a login while the site keeps monitoring, so it never pauses.
        test_fn = backend.test_recorder
        if not self.manage_recorders and not self._agent_paused:
            self._agent_paused = True
            test_fn = _test_with_agent_paused
        self.run_worker(
            test_fn, (address, user, password), self.connection_ok,
            "Testing the recorder connection…", hint=self.recorder_hint,
            timeout_ms=30000,
            timeout_message=("The recorder login check reached the 30-second safety limit. "
                             "Your credentials are still here; click Test Connection to retry. "
                             "If the recorder opens in your browser, export the support bundle.")
        )

    def connection_ok(self, result):
        self._set_login_loading(False)
        if not self.manage_recorders and backend.find_install_duplicate(
                self.install_recorders,
                {"address": self.recorder_address, "verified_recorder": result}) is not None:
            message = ("This recorder is already part of this installation. "
                       "Go back and choose another recorder.")
            self.login_error.setText(message)
            self.status.setText(message)
            return
        self.recorder_result = result
        self._show_recorder_summary(result)
        self.recorder_name_edit.setText(backend.unused_recorder_name(
            [entry["display_name"] for entry in self.install_recorders]))
        self.cameras_error.setText("")
        self.populate_cameras()
        self.go(4)

    def _show_recorder_summary(self, result: dict):
        self.recorder_summary.setText(
            f"{result['vendor']} {result['model']}  •  {len(result['channels'])} camera(s)  •  Connection verified")

    def _current_entry(self) -> dict:
        """The recorder on the camera step, in finalize_install's recorder shape."""
        return {
            "address": self.recorder_address,
            "username": self.recorder_user,
            "password": self.recorder_password,
            "display_name": (self.recorder_name_edit.text().strip()
                             or backend.default_recorder_name(len(self.install_recorders))),
            "verified_recorder": self.recorder_result,
            "profiles": self.profiles(),
            "hint": self.recorder_hint,
        }

    def _install_entries(self) -> list[dict]:
        entries = list(self.install_recorders)
        if self.recorder_result:
            entries.append(self._current_entry())
        return entries

    def populate_cameras(self):
        rows = backend.camera_rows_by_recorder(
            self._install_entries() if not self.manage_recorders
            else [{"display_name": "New recorder", "verified_recorder": self.recorder_result}])
        self.camera_table.setRowCount(len(rows))
        for index, values in enumerate(rows):
            for col, value in enumerate(values):
                item = QTableWidgetItem(value)
                item.setFlags(item.flags() & ~Qt.ItemIsEditable)
                self.camera_table.setItem(index, col, item)
        self._refresh_install_controls()

    def profiles(self):
        """Connectivity-first defaults; richer camera configuration belongs in portal."""
        return backend.default_camera_profiles(self.recorder_result)

    def add_install_recorder(self):
        """Keep the recorder on screen and find the next one (first install only)."""
        if self._busy or self.manage_recorders or not self.recorder_result:
            return
        problem = self._install_problem(adding=True)
        if problem:
            self._refuse_install(problem)
            return
        entry = self._current_entry()
        self.install_recorders.append(entry)
        self.recorder_address = ""
        self.recorder_password = ""
        self.recorder_result = None
        self.recorder_hint = None
        self.manual_ip.clear()
        self.password_edit.clear()
        self.login_error.clear()
        self.go(2)
        known = list(self._discovered.values())
        if known:
            self.recorder_list.clear()
            self.show_recorders(known)
        else:
            self.search_recorders()
        self.status.setText(
            f"{entry['display_name']} is ready to connect. Select or enter the next recorder.")

    def _install_problem(self, adding: bool) -> str | None:
        """Why the recorders on the camera step cannot be connected as they are, in
        the words finalize_install would use; None when they can. Checked in the UI
        so an installer child never ends the whole installation over a typo."""
        if not self.recorder_name_edit.text().strip() and (adding or self.install_recorders):
            return "Give each recorder a name."
        return backend.install_recorders_problem(self._install_entries())

    def _refuse_install(self, message: str):
        """Keep the technician on the camera step with the reason, inline (no modal box)."""
        self.cameras_error.setText(message)
        self.status.setText(message)

    def _show_install_entry(self, entry: dict):
        """Put an already chosen recorder back on the camera step, as it was."""
        self.recorder_address = entry["address"]
        self.recorder_user = entry["username"]
        self.recorder_password = entry["password"]
        self.recorder_result = entry["verified_recorder"]
        self.recorder_hint = entry.get("hint")
        self.manual_ip.setText(self.recorder_address)
        self.user_edit.setText(self.recorder_user)
        self.password_edit.setText(self.recorder_password)
        self.selected_recorder.setText(f"Recorder: {self.recorder_address}")
        self.login_error.setText("")
        self.cameras_error.setText("")
        self._show_recorder_summary(self.recorder_result)
        self.recorder_name_edit.setText(entry["display_name"])
        self.populate_cameras()
        self.go(4)

    def return_to_cameras(self):
        """Leave Find Recorder / Login without a further recorder (first install)."""
        if self.manage_recorders or not self.install_recorders:
            return
        if self._busy:
            if self.stack.currentIndex() != 2:
                return                  # a recorder login is being checked; let it finish
            # Abandon discovery as Use this IP does; a late result is ignored.
            self._worker_seq += 1
            self._active_worker = 0
            self.set_busy(False)
            self._set_discovery_loading(False)
        self._show_install_entry(self.install_recorders.pop())
        self.status.setText("Add another recorder or connect the recorders listed.")

    def remove_install_recorder(self):
        """Take the selected recorder out of this installation before Connect."""
        if self._busy or self.manage_recorders:
            return
        entries = self._install_entries()
        if len(entries) < 2:
            return
        item = self.install_list.currentItem()
        if item is None:
            self.cameras_error.setText("Select the recorder to remove.")
            return
        index = int(item.data(Qt.UserRole))
        removed = entries[index]["display_name"]
        self.install_list.setCurrentRow(-1)
        if index < len(self.install_recorders):
            del self.install_recorders[index]
            self.cameras_error.setText("")
            self.populate_cameras()
        else:                           # the recorder on screen: bring back the previous one
            self._show_install_entry(self.install_recorders.pop())
        self.status.setText(f"{removed} removed from this installation.")

    def install_plan(self) -> dict:
        """finalize_install arguments for the recorders chosen in this installation."""
        entries = self._install_entries()
        primary, additional = entries[0], entries[1:]
        default = backend.default_recorder_name(0)
        return {
            "args": (self.config_path, dict(self.public), self.code_edit.text().strip(),
                     primary["address"], primary["username"], primary["password"],
                     "custom", primary["profiles"]),
            "kwargs": {
                "hint": primary["hint"],
                "verified_recorder": primary["verified_recorder"],
                "additional_recorders": additional or None,
                "primary_display_name": (primary["display_name"]
                                         if primary["display_name"] != default else None),
            },
        }

    def begin_finalize(self):
        if self._busy:
            return
        if not self.manage_recorders and self.stack.currentIndex() == 4:
            # The whole recorder set is checked here, not by finalize_install on the
            # Connect page, where a refusal would end an installer child.
            problem = self._install_problem(adding=False)
            if problem:
                self._refuse_install(problem)
                return
        self.go(5)
        self.retry_btn.hide()
        self.incomplete_status_btn.hide()
        self.incomplete_bundle_btn.hide()
        self.incomplete_exit_btn.hide()
        self.connect_error.setText("")
        self.progress_bar.setRange(0, 0)
        public = dict(self.public)
        if self.manage_recorders:
            args = (
                self.config_path, public, self.recorder_address,
                self.recorder_user, self.recorder_password,
            )
            self.run_worker(
                backend.add_existing_site_recorder,
                args,
                self.finalize_ok,
                "Adding this recorder to WatchLog…",
                hint=self.recorder_hint,
                verified_recorder=self.recorder_result,
                timeout_ms=90000,
                timeout_message=(
                    "WatchLog could not verify the recorder cutover within 90 seconds. "
                    "Open Site Status before retrying so the same recorder is not added twice."
                ),
            )
        else:
            plan = self.install_plan()
            extra = len(plan["kwargs"]["additional_recorders"] or [])
            # Each further recorder adds its credential, its WatchLog link and its cameras.
            # finalize_install also starts the background Agent and waits for its proof
            # (up to BACKGROUND_READY_TIMEOUT_SECONDS). Field (Al-Khalid, 5.1.2): a 50 s
            # watchdog fired inside that wait, Setup exited 2, and the Agent it had just
            # started kept reporting. The watchdog must outlast the backend's own bounds.
            seconds = 60 + 20 * extra + backend.BACKGROUND_READY_TIMEOUT_SECONDS
            self.run_worker(
                backend.finalize_install,
                plan["args"],
                self.finalize_ok,
                "Connecting to WatchLog…",
                timeout_ms=seconds * 1000,
                timeout_message=(
                    f"WatchLog could not finish the site connection within {seconds} seconds. "
                    "Installation has been stopped cleanly; the previous working agent is kept "
                    "when this is an upgrade."
                ),
                **plan["kwargs"],
            )
        # On the connecting page use the page-local progress label too.
        self.status.setText("")

    def finalize_ok(self, result):
        if self.manage_recorders:
            self.final_result = result or {}
            self.agent_start = self.final_result.get("agent_start") or {}
            self.progress_bar.setRange(0, 1)
            self.progress_bar.setValue(1)
            if not self.final_result.get("ok"):
                self.progress_label.setText("WatchLog could not add this recorder.")
                self.connect_error.setText(
                    "The recorder was not added. Retry or export a support bundle."
                )
                self.retry_btn.show()
                self.incomplete_status_btn.show()
                self.incomplete_bundle_btn.show()
                self.incomplete_exit_btn.show()
                return
            if not self.final_result.get("connected"):
                self.progress_label.setText("Recorder saved; connection not yet verified.")
                self.connect_error.setText(
                    "WatchLog kept the recorder configuration but could not yet confirm "
                    "the restarted background connection. Open Site Status before retrying."
                )
                self.incomplete_status_btn.show()
                self.incomplete_bundle_btn.show()
                self.incomplete_exit_btn.show()
                return

            count = int(self.final_result.get("recorder_count") or 0)
            cameras = int(self.final_result.get("camera_count") or 0)
            self.success_summary.setText(
                f"✓ Recorder added to this WatchLog site\n"
                f"✓ {cameras} camera channel(s) verified on this recorder\n"
                f"✓ {count} recorder(s) configured on this PC\n"
                f"✓ Recorder credential protected on this PC\n\n"
                f"{self.final_result.get('vendor') or ''} "
                f"{self.final_result.get('model') or ''}".strip()
            )
            self.progress_label.setText("Connected.")
            self.go(6)
            self.status.setText(
                "Recorder added. Add another recorder or finish."
            )
            if hasattr(self, "add_recorder_btn"):
                self.add_recorder_btn.show()
            return

        # finalize_install reuses the Step 04 recorder proof, encrypts the credential,
        # enrolled/authenticated the site, synced cameras, sent a heartbeat and started the
        # background agent. Those are the REQUIRED installation proofs.
        #
        # Build 39 field evidence showed the old design then launched the much broader
        # --accept suite and kept the technician on Step 06 even though the connected site
        # was already reporting. Closing the window succeeded because site_connected was
        # already true. Therefore acceptance is a POST-INSTALL diagnostic, not an installer
        # gate. Site Status can run it later without blocking installation.
        self.final_result = result
        self.agent_start = (result or {}).get("agent_start") or {}
        self.site_connected = bool((result or {}).get("connected"))

        self.progress_bar.setRange(0, 1)
        self.progress_bar.setValue(1)

        if not self.site_connected:
            message = (
                "The recorder and WatchLog site were reached, but the background WatchLog "
                "service did not start."
            )
            if self.installer_child:
                self._terminal_installer_failure(
                    message + " The installer will restore the previous working version "
                    "automatically when this is an upgrade."
                )
                return
            self.progress_label.setText("WatchLog could not start in the background.")
            self.connect_error.setText(message + " Retry setup or export a support bundle.")
            self.retry_btn.setText("Retry")
            self.retry_btn.show()
            self.incomplete_status_btn.show()
            self.incomplete_bundle_btn.show()
            self.incomplete_exit_btn.show()
            return

        self.progress_label.setText("Connected.")
        recorders = result.get("recorders") or []
        if recorders:
            lines = "".join(
                (f"✓ {r['display_name']}: {r.get('camera_count', 0)} camera(s) connected\n"
                 if r.get("cloud_linked") else
                 f"! {r['display_name']}: link to WatchLog not confirmed\n")
                for r in recorders)
            base = (
                f"✓ {len(recorders)} recorders verified, each with its own login\n"
                f"✓ WatchLog site linked\n"
                f"{lines}"
                f"✓ Recorder credentials encrypted on this PC\n"
                f"{self._background_line()}"
            )
        else:
            base = (
                f"✓ Recorder verified\n"
                f"✓ WatchLog site linked\n"
                f"✓ {result.get('camera_count', 0)} camera(s) connected\n"
                f"✓ Recorder credential encrypted on this PC\n"
                f"{self._background_line()}\n\n"
                f"{result.get('vendor', '')} {result.get('model', '')}"
            )
        self.success_summary.setText(base)
        self.install_recorders = []
        self.go(6)
        # Standalone Setup can keep adding recorders to the now-connected site.
        self.add_recorder_btn.setVisible(not self.installer_child)
        if self.installer_child:
            # Give the technician a brief visual confirmation, then return exit 0
            # to NSIS automatically. Standalone "WatchLog Setup" remains open and
            # still uses the Finish button.
            self.status.setText("Installation complete. Finishing automatically…")
            QTimer.singleShot(1800, self.finish)

    def begin_add_another_recorder(self):
        """Reuse the proven discovery/login flow without re-enrolling the site."""
        if self.installer_child:
            return
        self.manage_recorders = True
        self.install_recorders = []
        self.add_another_btn.hide()
        self.recorder_name_label.hide()
        self.recorder_name_edit.hide()
        self.recorder_address = ""
        self.recorder_password = ""
        self.recorder_result = None
        self.recorder_hint = None
        self._discovered = {}
        self.recorder_list.clear()
        self.manual_ip.clear()
        self.password_edit.clear()
        self.login_error.clear()
        self.connect_error.clear()
        self.retry_btn.hide()
        self.incomplete_status_btn.hide()
        self.incomplete_bundle_btn.hide()
        self.incomplete_exit_btn.hide()
        self.go(2)
        self.search_recorders()

    def _background_line(self) -> str:
        """State only what register-service actually proved.

        A successful registration now requires BOTH the scheduled task to be Running
        and a fresh background-agent cloud heartbeat marker created after that task
        starts. This avoids the old false-positive where the PowerShell supervisor was
        alive while watchlog-agent.exe repeatedly failed underneath it.
        """
        info = getattr(self, "agent_start", None) or {}
        if info.get("started") and info.get("proven", True):
            return "✓ WatchLog background connector started and reached WatchLog"
        if info.get("started"):
            return ("! WatchLog is running but has not yet confirmed the recorder — "
                    "Site Status shows when it connects")
        return ("! WatchLog background connector could not prove it is reporting — "
                "retry setup or export a support bundle")

    def acceptance_done(self, acc):
        result = self.final_result or {}
        self.progress_bar.setRange(0, 1)
        self.progress_bar.setValue(1)
        acc = acc or {}
        verdict = acc.get("verdict", StatusController.CANNOT_VERIFY)
        # FAIL CLOSED (P1.1): advance to the green Ready page ONLY when acceptance really passed.
        # A missing / unparseable / could-not-run report BLOCKS Ready — it never reaches READY.
        if acc.get("ready", False):
            base = (f"✓ Recorder verified\n✓ WatchLog site linked\n"
                    f"✓ {result.get('camera_count', 0)} camera(s) connected\n"
                    f"✓ Recorder credential encrypted on this PC\n"
                    f"{self._background_line()}\n"
                    f"{self._push_line()}\n\n"
                    f"{result.get('vendor', '')} {result.get('model', '')}")
            if acc.get("warnings"):
                base += "\n\nWarnings:\n" + "\n".join(f"• {w}" for w in acc["warnings"])
            self.success_summary.setText(f"{verdict}\n\n{base}")
            self.go(6)
        else:
            detail = (acc.get("failed") or [])
            reason = ("\n\nThese required checks need attention before WatchLog is ready:\n" +
                      "\n".join(f"• {f}" for f in detail)) if detail else \
                     "\n\nWatchLog could not verify this installation. Fix the issue and retry, or "\
                     "export a support bundle for help."
            self.connect_error.setText(verdict + reason)
            self.retry_btn.setText("Retry")
            self.retry_btn.show()
            self.incomplete_status_btn.show()
            self.incomplete_bundle_btn.show()
            self.incomplete_exit_btn.show()

    def open_site_status(self):
        # Post-install, the same WatchLog app opens the Site Status / control panel.
        import site_status_gui
        self._status_win = site_status_gui.SiteStatusWindow(self.config_path)
        self._status_win.show()

    def export_support_bundle_action(self):
        dest, _ = QFileDialog.getSaveFileName(self, "Save Support Bundle", "watchlog-support.zip",
                                              "Zip Archive (*.zip)")
        if not dest:
            return
        ctrl = StatusController()
        self.run_worker(lambda progress=None: ctrl.export_support_bundle(dest_path=dest), (),
                        lambda r: QMessageBox.information(self, "Support Bundle",
                            f"Saved to:\n{r['path']}" if r.get("ok") else "Support bundle could not be created."),
                        "Creating support bundle…")

    def _close_installer_child(self, code: int) -> None:
        """Terminate every top-level window owned by the installer-child process."""
        self.exit_code = int(code)

        # Site Status can be opened from Ready and is a separate top-level
        # window. Close it explicitly so it can never keep NSIS ExecWait alive.
        status_win = getattr(self, "_status_win", None)
        if status_win is not None:
            try:
                status_win.close()
            except Exception:
                pass

        app = QApplication.instance()
        if app is not None:
            for widget in list(app.topLevelWidgets()):
                try:
                    widget.close()
                except Exception:
                    pass
            if int(code) == 0:
                app.exit(0)
            else:
                app.exit(int(code))
        else:
            self.close()

    def _terminal_installer_failure(self, message: str, delay_ms: int = 1400) -> None:
        """Show one short terminal error, then return non-zero to NSIS automatically."""
        self.exit_code = 2
        self.set_busy(False)
        self.progress_bar.setRange(0, 1)
        self.progress_bar.setValue(0)
        self.progress_label.setText("WatchLog could not complete installation.")
        self.connect_error.setText(message + "\n\nClosing automatically…")
        self.retry_btn.hide()
        self.incomplete_status_btn.hide()
        self.incomplete_bundle_btn.hide()
        self.incomplete_exit_btn.hide()
        self.status.setText("Installation stopped. Closing automatically…")
        QTimer.singleShot(int(delay_ms), lambda: self._close_installer_child(2))

    def finish(self):
        self.exit_code = 0
        if self.installer_child:
            self._close_installer_child(0)
            return
        self.close()

    def cancel(self):
        if self._busy:
            reply = QMessageBox.question(self, "Cancel WatchLog Setup",
                "A setup check is still running. Cancel setup?",
                QMessageBox.Yes | QMessageBox.No, QMessageBox.No)
            if reply != QMessageBox.Yes:
                return
        # A CONNECTED site is a SUCCESSFUL install, even if the customer closes the
        # window during verification. Exiting non-zero makes NSIS abort and skip the
        # uninstaller + Add/Remove Programs entries, leaving a working site that Windows
        # does not know is installed. Verification status belongs on the screen, not in
        # the installer's exit code.
        self.exit_code = 0 if getattr(self, "site_connected", False) else 1
        self.close()

    def _resume_agent_if_unfinished(self) -> None:
        # Setup paused the running Agent and the site did not connect: start the previous
        # Agent again so the site keeps the monitoring it had. A connected site's Agent was
        # (re)started by finalize itself.
        if self._agent_paused and not getattr(self, "site_connected", False):
            self._agent_paused = False
            try:
                backend.resume_background_agent()
            except Exception:  # noqa: BLE001 - closing Setup must never fail
                pass

    def closeEvent(self, event: QCloseEvent):
        self._resume_agent_if_unfinished()
        # The window X / Alt+F4 does NOT go through cancel(), so it kept the exit_code=1
        # default even on a fully connected site. NSIS treats non-zero as a failed install
        # and Aborts, skipping WriteUninstaller and the Add/Remove Programs keys -- which is
        # exactly what left a customer with a working, reporting site that Windows did not
        # know was installed. Apply the same rule here: a connected site is a successful
        # install however the window was closed.
        if getattr(self, "site_connected", False) and self.exit_code != 0:
            self.exit_code = 0
        event.accept()


def _test_with_agent_paused(address: str, username: str, password: str, **kwargs):
    # run_worker passes hint= and progress= like any worker. Refusing them (5.1.0-5.1.6)
    # failed the first test before the Agent was stopped, so it kept the recorder busy.
    backend.pause_background_agent()
    return backend.test_recorder(address, username, password, **kwargs)


def _emit_line(line: str) -> None:
    """Write a line to the parent console even from this windowed (noconsole)
    frozen build, so `--version` is readable by support and CI."""
    import os
    try:
        if os.name == "nt":
            import ctypes
            ctypes.windll.kernel32.AttachConsole(-1)  # ATTACH_PARENT_PROCESS
            with open("CONOUT$", "w", encoding="utf-8") as con:
                con.write(line + "\n")
                con.flush()
            return
    except Exception:
        pass
    try:
        print(line, flush=True)
    except Exception:
        pass


class AddRecorderDialog(QDialog):
    """Post-install add-recorder flow using the production activation/rollback path."""
    def __init__(self, config_path: Path, parent=None):
        super().__init__(parent)
        self.config_path = config_path
        self.public = backend.read_public_defaults(config_path)
        self.pool = QThreadPool.globalInstance()
        self.result = None
        self._hint = None
        self.setWindowTitle("Add CCTV Recorder")
        self.setMinimumSize(620, 560)
        self.setStyleSheet(STYLE)

        root = QVBoxLayout(self)
        root.setContentsMargins(28, 24, 28, 24)
        root.setSpacing(12)
        root.addWidget(label("ADD RECORDER", "eyebrow"))
        root.addWidget(label("Connect another CCTV recorder", "title"))
        root.addWidget(label(
            "WatchLog checks this local network only. Recorder credentials stay protected on this PC.",
            "muted"))

        frame, lay = card_layout()
        row = QHBoxLayout()
        self.search_btn = QPushButton("Search Network")
        self.search_btn.setObjectName("secondary")
        self.search_btn.clicked.connect(self.search)
        row.addWidget(self.search_btn)
        row.addStretch(1)
        lay.addLayout(row)

        self.found = QListWidget()
        self.found.setMaximumHeight(130)
        self.found.itemClicked.connect(self._picked)
        lay.addWidget(self.found)

        lay.addWidget(label("LOCAL ADDRESS", "eyebrow"))
        self.address_edit = QLineEdit()
        self.address_edit.setPlaceholderText("192.168.1.108")
        lay.addWidget(self.address_edit)

        lay.addWidget(label("USERNAME", "eyebrow"))
        self.user_edit = QLineEdit("admin")
        lay.addWidget(self.user_edit)

        lay.addWidget(label("PASSWORD", "eyebrow"))
        self.password_edit = QLineEdit()
        self.password_edit.setEchoMode(QLineEdit.Password)
        lay.addWidget(self.password_edit)

        self.progress = QProgressBar()
        self.progress.setRange(0, 0)
        self.progress.hide()
        lay.addWidget(self.progress)
        self.status = label("", "muted")
        lay.addWidget(self.status)
        root.addWidget(frame)

        actions = QHBoxLayout()
        actions.addStretch(1)
        cancel = QPushButton("Cancel")
        cancel.setObjectName("ghost")
        cancel.clicked.connect(self.reject)
        actions.addWidget(cancel)
        self.add_btn = QPushButton("Test & Add Recorder")
        self.add_btn.clicked.connect(self.add)
        actions.addWidget(self.add_btn)
        root.addLayout(actions)

    def _busy(self, value: bool, message: str = ""):
        for widget in (
            self.search_btn, self.add_btn, self.address_edit,
            self.user_edit, self.password_edit
        ):
            widget.setEnabled(not value)
        self.progress.setVisible(value)
        if message:
            self.status.setText(message)

    def search(self):
        self._busy(True, "Searching the local network…")
        worker = Worker(backend.discover_recorders)
        worker.signals.progress.connect(self.status.setText)
        worker.signals.finished.connect(self._search_done)
        worker.signals.failed.connect(self._search_failed)
        self.pool.start(worker)

    def _search_done(self, rows):
        self._busy(False, "Select a recorder, or enter its local address manually.")
        self.found.clear()
        for row in rows or []:
            item = QListWidgetItem(
                f"{row.get('ip','')}  —  {row.get('label') or 'Recorder'}"
            )
            item.setData(Qt.UserRole, row)
            self.found.addItem(item)

    def _search_failed(self, _message):
        self._busy(
            False,
            "Automatic search could not complete. Enter the recorder address manually.",
        )

    def _picked(self, item):
        row = item.data(Qt.UserRole) or {}
        self._hint = dict(row)
        self.address_edit.setText(str(row.get("ip") or ""))

    def add(self):
        address = self.address_edit.text().strip()
        username = self.user_edit.text().strip()
        password = self.password_edit.text()
        if not address:
            self.status.setText("Enter or select the recorder's local address.")
            return
        if not username or not password:
            self.status.setText("Enter the recorder username and password.")
            return

        self._busy(True, "Testing and activating this recorder…")
        worker = Worker(
            backend.add_existing_site_recorder,
            self.config_path,
            self.public,
            address,
            username,
            password,
            hint=self._hint,
        )
        worker.signals.progress.connect(self.status.setText)
        worker.signals.finished.connect(self._added)
        worker.signals.failed.connect(self._failed)
        self.pool.start(worker)

    def _added(self, result):
        self.result = result
        self.password_edit.clear()
        self._busy(False)
        self.accept()

    def _failed(self, message):
        self.password_edit.clear()
        self._busy(False, message or "WatchLog could not add this recorder.")


class RecorderManagerWindow(QMainWindow):
    """Post-install recorder lifecycle manager. There is deliberately no hard delete."""
    def __init__(self, config_path: Path, parent=None):
        super().__init__(parent)
        self.config_path = config_path
        self.pool = QThreadPool.globalInstance()
        self._worker = None
        self._busy = False
        self.setWindowTitle("WatchLog — Manage Recorders")
        self.setMinimumSize(900, 600)
        self.setStyleSheet(STYLE)

        root = QWidget()
        self.setCentralWidget(root)
        outer = QVBoxLayout(root)
        outer.setContentsMargins(30, 26, 30, 24)
        outer.setSpacing(14)

        header = QHBoxLayout()
        title_col = QVBoxLayout()
        title_col.addWidget(label("SITE CCTV", "eyebrow"))
        title_col.addWidget(label("Manage recorders", "title"))
        title_col.addWidget(label(
            "Add or maintain the CCTV recorders connected to this site. "
            "Credentials stay on this PC.",
            "muted"))
        header.addLayout(title_col)
        header.addStretch(1)
        self.add_btn = QPushButton("+ Add Recorder")
        self.add_btn.clicked.connect(self.add_recorder)
        header.addWidget(self.add_btn)
        outer.addLayout(header)

        self.table = QTableWidget(0, 6)
        self.table.setHorizontalHeaderLabels([
            "Recorder", "Device", "Local address", "State", "Primary", "WatchLog link"
        ])
        for col in (0, 1, 2):
            self.table.horizontalHeader().setSectionResizeMode(col, QHeaderView.Stretch)
        for col in (3, 4, 5):
            self.table.horizontalHeader().setSectionResizeMode(
                col, QHeaderView.ResizeToContents
            )
        self.table.setSelectionBehavior(QTableWidget.SelectRows)
        self.table.setSelectionMode(QTableWidget.SingleSelection)
        self.table.itemSelectionChanged.connect(self._selection_changed)
        outer.addWidget(self.table, 1)

        self.progress = QProgressBar()
        self.progress.setRange(0, 0)
        self.progress.hide()
        outer.addWidget(self.progress)
        self.status = label("", "muted")
        outer.addWidget(self.status)

        actions = QHBoxLayout()
        self.rename_btn = QPushButton("Rename")
        self.rename_btn.setObjectName("secondary")
        self.rename_btn.clicked.connect(self.rename_selected)
        actions.addWidget(self.rename_btn)

        self.primary_btn = QPushButton("Make Primary")
        self.primary_btn.setObjectName("secondary")
        self.primary_btn.clicked.connect(self.make_primary_selected)
        actions.addWidget(self.primary_btn)

        self.enable_btn = QPushButton("Disable")
        self.enable_btn.setObjectName("secondary")
        self.enable_btn.clicked.connect(self.toggle_selected)
        actions.addWidget(self.enable_btn)
        actions.addStretch(1)
        outer.addLayout(actions)

        actions = QHBoxLayout()
        self.repair_btn = QPushButton("Repair Login")
        self.repair_btn.setObjectName("secondary")
        self.repair_btn.clicked.connect(self.repair_selected)
        actions.addWidget(self.repair_btn)

        self.recovery_btn = QPushButton("Recover Address")
        self.recovery_btn.setObjectName("secondary")
        self.recovery_btn.clicked.connect(self.recover_selected)
        actions.addWidget(self.recovery_btn)

        self.resume_recovery_btn = QPushButton("Resume Monitoring")
        self.resume_recovery_btn.setObjectName("secondary")
        self.resume_recovery_btn.clicked.connect(self.resume_recovery_selected)
        actions.addWidget(self.resume_recovery_btn)

        actions.addStretch(1)
        self.close_btn = QPushButton("Close")
        self.close_btn.clicked.connect(self.close)
        actions.addWidget(self.close_btn)
        outer.addLayout(actions)
        self.refresh()

    def _selected(self):
        row = self.table.currentRow()
        if row < 0:
            return None
        item = self.table.item(row, 0)
        return item.data(Qt.UserRole) if item else None

    def _set_busy(self, busy: bool, message: str = ""):
        self._busy = busy
        for button in (
            self.add_btn, self.rename_btn, self.primary_btn,
            self.enable_btn, self.repair_btn, self.recovery_btn, self.resume_recovery_btn, self.close_btn
        ):
            button.setEnabled(not busy)
        self.table.setEnabled(not busy)
        self.progress.setVisible(busy)
        if message:
            self.status.setText(message)
        if not busy:
            self._selection_changed()

    def _selection_changed(self):
        row = self._selected()
        enabled = row is not None and not self._busy
        self.rename_btn.setEnabled(enabled)
        self.repair_btn.setEnabled(enabled)
        self.recovery_btn.setEnabled(bool(enabled and row.get("recovery_eligible")))
        self.resume_recovery_btn.setEnabled(bool(enabled and row.get("recovery_eligible")
                                                  and row.get("strict_recovery_transport")))
        self.primary_btn.setEnabled(
            bool(enabled and row and not row.get("is_primary")
                 and row.get("is_configured") and row.get("cloud_linked"))
        )
        if row:
            configured = bool(row.get("is_configured"))
            protected_original = bool(configured and row.get("continuity_owner"))
            self.enable_btn.setEnabled(bool(enabled and not protected_original))
            self.enable_btn.setText(
                "Keep enabled" if protected_original
                else "Disable" if configured
                else "Re-enable"
            )
            self.enable_btn.setToolTip(
                "This original WatchLog recorder must stay enabled to preserve "
                "monitoring-history continuity. Another recorder can still be made primary."
                if protected_original else ""
            )
        else:
            self.enable_btn.setEnabled(False)
            self.enable_btn.setToolTip("")

    def refresh(self):
        try:
            rows = backend.list_managed_recorders(self.config_path)
        except Exception as exc:
            self.status.setText(
                str(exc) or "WatchLog could not read the local recorder list."
            )
            rows = []
        self.table.setRowCount(len(rows))
        for index, row in enumerate(rows):
            device = " ".join(
                x for x in (row.get("vendor"), row.get("model")) if x
            ) or "Recorder"
            values = [
                row.get("display_name") or "Recorder",
                device,
                row.get("url") or "—",
                backend.managed_recorder_state(row),
                "Yes" if row.get("is_primary") else "No",
                "Linked" if row.get("cloud_linked") else "Pending sync",
            ]
            for col, value in enumerate(values):
                item = QTableWidgetItem(str(value))
                item.setFlags(item.flags() & ~Qt.ItemIsEditable)
                if col == 0:
                    item.setData(Qt.UserRole, row)
                self.table.setItem(index, col, item)
        self.status.setText(
            f"{len(rows)} recorder{'s' if len(rows) != 1 else ''} configured locally."
            if rows else "No recorder is configured locally."
        )
        if rows:
            self.table.selectRow(0)
        else:
            self._selection_changed()

    def _run_change(self, fn, *args, message: str, success):
        """``success`` is the status text, or a function of the change's result."""
        if self._busy:
            return
        self._set_busy(True, message)
        worker = Worker(fn, *args)
        worker.signals.progress.connect(self.status.setText)
        worker.signals.finished.connect(
            lambda result: self._change_done(
                success(result) if callable(success) else success)
        )
        worker.signals.failed.connect(self._change_failed)
        self._worker = worker
        self.pool.start(worker)

    def _change_done(self, message: str):
        self._worker = None
        self._set_busy(False)
        self.refresh()
        self.status.setText(message)

    def _change_failed(self, message: str):
        self._worker = None
        self._set_busy(False)
        self.refresh()
        self.status.setText(message or "WatchLog could not apply that recorder change.")

    def closeEvent(self, event: QCloseEvent):
        if self._busy:
            event.ignore()
            return
        event.accept()

    def add_recorder(self):
        dialog = AddRecorderDialog(self.config_path, self)
        if dialog.exec() == QDialog.Accepted:
            self.refresh()
            result = dialog.result or {}
            if result.get("connected"):
                self.status.setText("Recorder added and WatchLog is reporting with the updated recorder set.")
            else:
                self.status.setText(
                    "Recorder added. WatchLog is starting with the updated recorder set; "
                    "check Site Status if it does not appear shortly."
                )

    def rename_selected(self):
        row = self._selected()
        if not row:
            return
        name, ok = QInputDialog.getText(
            self, "Rename Recorder", "Recorder name:",
            text=row.get("display_name") or "Recorder"
        )
        if not ok or not name.strip():
            return
        self._run_change(
            backend.rename_managed_recorder,
            self.config_path, row["local_id"], name.strip(),
            message="Updating the recorder name…",
            success="Recorder name updated.",
        )

    def make_primary_selected(self):
        row = self._selected()
        if not row or row.get("is_primary"):
            return
        reply = QMessageBox.question(
            self, "Make Primary Recorder",
            f"Use {row.get('display_name') or 'this recorder'} as this site's primary recorder? "
            "Existing evidence history stays attached to its original recorder.",
            QMessageBox.Yes | QMessageBox.No, QMessageBox.No
        )
        if reply != QMessageBox.Yes:
            return
        self._run_change(
            backend.make_managed_recorder_primary,
            self.config_path, row["local_id"],
            message="Changing the primary recorder…",
            success="Primary recorder updated. Historical evidence ownership was preserved.",
        )

    def toggle_selected(self):
        row = self._selected()
        if not row:
            return
        if row.get("is_configured") and row.get("continuity_owner"):
            QMessageBox.information(
                self, "Keep Original Recorder Enabled",
                "This original WatchLog recorder must stay enabled to preserve "
                "monitoring history. You can make another recorder primary."
            )
            return
        if row.get("is_configured"):
            reply = QMessageBox.question(
                self, "Disable Recorder",
                "Disable this recorder for future WatchLog monitoring? "
                "Historical evidence and configuration are preserved.",
                QMessageBox.Yes | QMessageBox.No, QMessageBox.No
            )
            if reply != QMessageBox.Yes:
                return
            self._run_change(
                backend.disable_managed_recorder,
                self.config_path, row["local_id"],
                message="Disabling this recorder…",
                success=backend.disabled_recorder_message,
            )
        else:
            self._run_change(
                backend.enable_managed_recorder,
                self.config_path, row["local_id"],
                message="Re-enabling this recorder…",
                success="Recorder re-enabled.",
            )

    def recover_selected(self):
        row = self._selected()
        if self._busy or not row or not row.get("recovery_eligible"):
            return
        url, ok = QInputDialog.getText(
            self, "Recover Recorder Address",
            "Enter the exact alternate private HTTP(S) address approved for this recorder:"
        )
        if not ok or not url.strip():
            return
        reply = QMessageBox.question(
            self, "Stage Recorder Address Recovery",
            "This requires an approved maintenance window. Stop WatchLog Agent and "
            "disable its scheduled task first. Only the saved recorder's verified "
            "address is changed. HTTPS must have a trusted certificate. "
            "Monitoring will remain stopped after staging; resume the installed task "
            "explicitly and verify this recorder's camera views. Continue?",
            QMessageBox.Yes | QMessageBox.No, QMessageBox.No)
        if reply != QMessageBox.Yes:
            return
        self._run_change(backend.stage_managed_recorder_recovery,
                         self.config_path, row["local_id"], url.strip(),
                         message="Verifying the approved recorder address...",
                         success="Address staged. Monitoring is still stopped. Select Resume Monitoring "
                                 "and verify this recorder's camera views.")

    def resume_recovery_selected(self):
        row = self._selected()
        if (self._busy or not row or not row.get("recovery_eligible")
                or not row.get("strict_recovery_transport")):
            return
        reply = QMessageBox.question(
            self, "Resume Site Monitoring",
            "Start the installed WatchLog Agent for this site after rechecking "
            "the recovered recorder? This resumes monitoring for every configured "
            "recorder. Verify camera views before ending the maintenance window.",
            QMessageBox.Yes | QMessageBox.No, QMessageBox.No)
        if reply != QMessageBox.Yes:
            return
        self._run_change(backend.resume_recovered_recorder, self.config_path,
                         row["local_id"], row["url"],
                         message="Rechecking the recovered recorder...",
                         success=backend.recovered_recorder_resume_message)

    def repair_selected(self):
        row = self._selected()
        if self._busy or not row:
            return
        username, ok = QInputDialog.getText(
            self, "Recorder Login", "Username:", text="admin"
        )
        if not ok or not username.strip():
            return
        password, ok = QInputDialog.getText(
            self, "Recorder Login", "Password:", QLineEdit.Password
        )
        if not ok or not password:
            return

        self._set_busy(True, "Testing this recorder login…")
        worker = Worker(
            backend.repair_managed_recorder_credential,
            row["local_id"], username, password
        )
        worker.signals.progress.connect(self.status.setText)
        worker.signals.finished.connect(
            lambda _result: self._change_done("Recorder login verified and updated.")
        )
        worker.signals.failed.connect(self._change_failed)
        self._worker = worker
        self.pool.start(worker)


def _run_ui_selftest(*, installer_child: bool = False) -> int:
    """Exercise the exact packaged Qt recorder-selection and installer lifecycle."""
    os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
    app = QApplication.instance() or QApplication(sys.argv[:1])
    _mark("qapplication")
    old_pd = os.environ.get("PROGRAMDATA")
    try:
        with tempfile.TemporaryDirectory(prefix="wl-ui-selftest-") as td:
            os.environ["PROGRAMDATA"] = td
            window = SetupWindow(Path(td) / "watchlog.ini", installer_child=installer_child)
            _mark("window_constructed")
            # Show the real window even on the offscreen Qt platform so the lifecycle
            # assertion can prove that installer-child mode actually closes it.
            window.show()
            app.processEvents()
            _mark("first_visible")
            window.go(2)
            window.show_recorders([{
                "ip": "10.10.10.2",
                "label": "Dahua-family recorder candidate",
                "source": "Network fingerprint",
                "ports": [80, 37777],
                "vendor_hint": "dahua",
            }])
            app.processEvents()
            current = window.recorder_list.currentItem()
            if current is None or not current.isSelected():
                return 21
            if window.manual_ip.text().strip() != "10.10.10.2":
                return 22

            # Recreate Build 37: visible/current row but empty address field.
            window.manual_ip.clear()
            window.recorder_continue()
            app.processEvents()
            if window.recorder_address != "10.10.10.2" or window.stack.currentIndex() != 3:
                return 23

            # Recreate the asynchronous discovery race.
            window.go(2)
            window.set_busy(True, "Searching the local network…")
            window._set_discovery_loading(True)
            if window.recorder_next.isEnabled():
                return 24
            # Build 74 trapped the technician until discovery returned. The fixed
            # packaged UI must keep the deterministic manual-IP path available.
            if not window.manual_ip.isEnabled() or not window.manual_use.isEnabled():
                return 25
            window.manual_ip.setText("10.10.10.2")
            window._active_worker = 91
            window.recorder_continue()
            app.processEvents()
            if window.stack.currentIndex() != 3 or window._active_worker != 0:
                return 26

            # Discovery watchdog itself must recover to a usable page, not spinner-forever.
            window.go(2)
            window._active_worker = 92
            window._set_discovery_loading(True)
            window._worker_timeout(92, "discovery watchdog fired")
            app.processEvents()
            if window.discovery_progress.isVisible():
                return 27
            if not window.manual_use.isEnabled() or "watchdog" not in window.discovery_status.text():
                return 28

            # Exercise the DISCOVERY ENGINE inside the frozen setup executable, not just
            # a synthetic recorder-list row. The recorder exists only on the second CCTV
            # subnet, matching the multi-NIC field failure that Build 74 did not catch.
            import discover as _discover

            class _FakeConnect:
                def __enter__(self):
                    return self
                def __exit__(self, *_args):
                    return False

            probe_timeouts = []

            def _fake_connect(address, timeout=None):
                probe_timeouts.append(timeout)
                ip, port = address
                if ip == "10.44.7.119" and port == 8000:
                    return _FakeConnect()
                raise OSError("filtered")

            two_subnets = (["192.168.10", "10.44.7"], ["192.168.10.25", "10.44.7.20"])
            # The sweep's deadline clock is injected and stands still, so a loaded machine
            # cannot cut the sweep short or fail it (a 5 s wall-clock budget did, exit 30).
            simulated_hits = _discover.sweep(
                log=lambda *_a: None,
                progress=lambda *_a: None,
                _bases=two_subnets,
                _connect=_fake_connect,
                _clock=lambda: 0.0,
            )
            if 8000 not in dict(simulated_hits).get("10.44.7.119", []):
                return 29
            # Bounded work: the fast ports of both /24s, then only the found recorder's other
            # ports; every probe goes through the injected connect with a bounded timeout.
            expected_probes = (2 * 254 * len(_discover.SWEEP_FAST_PORTS)
                               + len(_discover.SWEEP_PORTS) - 1)
            if (len(probe_timeouts) != expected_probes
                    or not all(0 < t <= _discover.SWEEP_TIMEOUT for t in probe_timeouts)):
                return 30
            # Bounded time: once its clock passes the global deadline the sweep stops
            # without probing anything further.
            probe_timeouts.clear()
            readings = iter([0.0])
            late_hits = _discover.sweep(
                log=lambda *_a: None,
                progress=lambda *_a: None,
                _bases=two_subnets,
                _connect=_fake_connect,
                _clock=lambda: next(readings, _discover.DISCOVERY_DEADLINE_SECONDS + 1.0),
            )
            if late_hits or probe_timeouts:
                return 30

            # Standalone Setup keeps login timeout retryable. Installer-child timeout
            # is terminal and is exercised after the success/failure lifecycle checks below.
            if not installer_child:
                window.go(3)
                window.login_error.setText("")
                window.run_worker(
                    lambda progress=None: time.sleep(0.20), (), lambda _r: None,
                    "Testing the recorder connection…", timeout_ms=50,
                    timeout_message="login watchdog fired")
                deadline = time.monotonic() + 0.15
                while time.monotonic() < deadline:
                    app.processEvents()
                    time.sleep(0.01)
                if not window.login_next.isEnabled() or "watchdog" not in window.login_error.text():
                    return 31
                # Let the abandoned worker finish; its stale result must not move the UI.
                time.sleep(0.10)
                app.processEvents()
                if window.stack.currentIndex() != 3:
                    return 32

            # Multi-recorder FIRST install (WP-12): "Add another recorder" is reachable
            # before Connect, in installer-child mode too. Each recorder keeps its own
            # login, name and cameras, even when two recorders share channel numbers.
            def _verified(url, serial, names):
                return {"url": url, "vendor": "Selftest", "model": "NVR", "firmware": "",
                        "serial": serial, "driver": "onvif", "capabilities": None,
                        "verified_against_hardware": False,
                        "channels": [{"channel": str(i + 1), "name": name}
                                     for i, name in enumerate(names)]}

            window._discovered = {
                ip: {"ip": ip, "label": "Recorder candidate", "ports": [80]}
                for ip in ("10.10.10.2", "10.10.10.3")}
            window.recorder_address = "10.10.10.2"
            window.recorder_user, window.recorder_password = "selftest-a", "pw-a"
            window.connection_ok(_verified("http://10.10.10.2", "SELF-A", ["Gate", "Till"]))
            app.processEvents()
            if window.stack.currentIndex() != 4 or window.add_another_btn.isHidden():
                return 40
            window.recorder_name_edit.setText("Shop")
            window.add_install_recorder()
            app.processEvents()
            if window.stack.currentIndex() != 2 or len(window.install_recorders) != 1:
                return 41
            offered = [window.recorder_list.item(i).data(Qt.UserRole)
                       for i in range(window.recorder_list.count())]
            if offered != ["10.10.10.3"]:
                return 42
            window.manual_ip.setText("10.10.10.3")
            window.recorder_continue()
            if window.stack.currentIndex() != 3:
                return 43
            window.recorder_user, window.recorder_password = "selftest-b", "pw-b"
            window.connection_ok(_verified("http://10.10.10.3", "SELF-B", ["Yard", "Store"]))
            app.processEvents()
            if window.stack.currentIndex() != 4:
                return 44
            table = [tuple(window.camera_table.item(r, c).text() for c in range(3))
                     for r in range(window.camera_table.rowCount())]
            if table != [("Shop", "1", "Gate"), ("Shop", "2", "Till"),
                         ("Recorder 2", "1", "Yard"), ("Recorder 2", "2", "Store")]:
                return 45
            plan = window.install_plan()
            extra = plan["kwargs"]["additional_recorders"] or []
            if (plan["args"][3:6] != ("10.10.10.2", "selftest-a", "pw-a")
                    or plan["kwargs"]["primary_display_name"] != "Shop"):
                return 46
            if [(e["address"], e["username"], e["password"], e["display_name"])
                    for e in extra] != [("10.10.10.3", "selftest-b", "pw-b", "Recorder 2")]:
                return 47
            # The first recorder again under a new address (same serial) is refused.
            window.add_install_recorder()
            window.manual_ip.setText("10.10.10.9")
            window.recorder_continue()
            window.connection_ok(_verified("http://10.10.10.9", "SELF-A", ["Gate"]))
            app.processEvents()
            if window.stack.currentIndex() != 3 or "already part" not in window.login_error.text():
                return 48
            # That further recorder is abandoned: back to the cameras, nothing lost.
            if window.login_back_to_cameras_btn.isHidden():
                return 49
            window.login_back_to_cameras_btn.click()
            app.processEvents()
            if (window.stack.currentIndex() != 4 or len(window.install_recorders) != 1
                    or window.recorder_name_edit.text() != "Recorder 2"):
                return 50
            # Connect refuses a repeated name on the camera step itself; on the Connect
            # page the refusal would end an installer child.
            window.recorder_name_edit.setText("shop")
            window.begin_finalize()
            app.processEvents()
            if (window.stack.currentIndex() != 4 or window._active_worker
                    or "different name" not in window.cameras_error.text()):
                return 51
            # A recorder chosen by mistake is removed; the plan keeps only the other.
            if window.install_list.count() != 2 or window.remove_recorder_btn.isHidden():
                return 52
            window.install_list.setCurrentRow(1)
            window.remove_recorder_btn.click()
            app.processEvents()
            plan = window.install_plan()
            if (window.install_recorders or plan["kwargs"]["additional_recorders"] is not None
                    or plan["args"][3] != "10.10.10.2" or window.stack.currentIndex() != 4):
                return 53
            window.install_recorders = []
            window.recorder_result = None

            # Recreate the Step 06 field outcome: core connection + background agent are
            # already proven. finalize_ok must go straight to Ready and must not launch
            # the long --accept diagnostic as another installer gate.
            window.finalize_ok({
                "connected": True,
                "agent_start": {"started": True, "detail": "test"},
                "recorder_push": {"configured": False, "verified": False, "detail": "test"},
                "camera_count": 4,
                "vendor": "Hikvision",
                "model": "Test NVR",
            })
            app.processEvents()
            if window.stack.currentIndex() != 6 or not window.site_connected:
                return 33

            if installer_child:
                deadline = time.monotonic() + 3.5
                while window.exit_code != 0 and time.monotonic() < deadline:
                    app.processEvents()
                    time.sleep(0.02)
                app.processEvents()
                if window.exit_code != 0 or window.isVisible():
                    return 34
                _mark("installer_child_closed")

                failed = SetupWindow(Path(td) / "watchlog.ini", installer_child=True)
                failed.show()
                failed.go(5)
                failed.finalize_ok({
                    "connected": False,
                    "agent_start": {"started": False, "detail": "simulated startup failure"},
                    "camera_count": 4,
                    "vendor": "Dahua",
                    "model": "Test XVR",
                })
                deadline = time.monotonic() + 3.0
                while failed.isVisible() and time.monotonic() < deadline:
                    app.processEvents()
                    time.sleep(0.02)
                app.processEvents()
                if failed.exit_code != 2 or failed.isVisible():
                    return 35

                timed = SetupWindow(Path(td) / "watchlog.ini", installer_child=True)
                timed.show()
                timed.go(3)
                timed._active_worker = 99
                timed._worker_timeout(99, "login watchdog fired")
                app.processEvents()
                if not timed.isVisible():
                    return 36
                if timed.exit_code != 1:
                    return 37
                if not timed.login_next.isEnabled():
                    return 38
                if "watchdog" not in timed.login_error.text():
                    return 39
                timed.close()
            else:
                window.close()
            _mark("selftest_done")
            return 0
    finally:
        if old_pd is None:
            os.environ.pop("PROGRAMDATA", None)
        else:
            os.environ["PROGRAMDATA"] = old_pd


REGISTRY_RESULT_SCHEMA = "watchlog.registry_selftest.v1"
# Upper bound for probing every recorder concurrently, so one unreachable recorder cannot
# stall the Repair/Upgrade window.
RECORDER_PROBE_SECONDS = 45.0


def _write_result_json(result_path: str | None, result: dict) -> None:
    if not result_path:
        return
    path = Path(result_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
    tmp.replace(path)


def _finish(result_path: str | None, result: dict) -> int:
    try:
        _write_result_json(result_path, result)
    except Exception:  # noqa: BLE001 - an unwritable result is a failed run
        return 2
    return 0 if result.get("ok") else 2


def _run_registry_selftest(result_path: str | None = None) -> int:
    """GUI-free proof that THIS packaged exe drives the multi-recorder storage path.

    Runs in a private temporary ProgramData, never the PC's real one: legacy singleton ->
    recorders.json + Secrets\\recorders\\<id>.dpapi, a stable re-migration, a second
    recorder with an independent credential, contexts built by the Agent's own loader,
    then rollback of the unbound recorder.
    """
    import secrets
    import uuid
    from types import SimpleNamespace

    result = {"schema": REGISTRY_RESULT_SCHEMA, "mode": "isolated", "ok": False, "checks": {}}

    def check(name: str, ok) -> None:
        result["checks"][name] = bool(ok)
        if not ok:
            raise AssertionError(name)

    old_pd = os.environ.get("PROGRAMDATA")
    try:
        with tempfile.TemporaryDirectory(prefix="wl-registry-selftest-",
                                         ignore_cleanup_errors=True) as td:
            os.environ["PROGRAMDATA"] = td
            data = Path(td) / "WatchLog"
            check("isolated_data_root", recorder_registry.data_dir() == data
                  and credential_store.data_dir() == data)
            data.mkdir(parents=True, exist_ok=True)
            ini = data / "watchlog.ini"
            ini.write_text("[watchlog]\nnvr_url = http://192.0.2.10\nnvr_driver = auto\n",
                           encoding="utf-8")
            first_pw, second_pw = secrets.token_urlsafe(18), secrets.token_urlsafe(18)
            credential_store.save_nvr_credential("selftest-one", first_pw)

            primary = recorder_registry.migrate_legacy_singleton(ini)
            check("legacy_migrated_to_primary", primary and primary["is_primary"]
                  and primary["continuity_owner"] and uuid.UUID(primary["local_id"]))
            blob = credential_store.recorder_credential_path(primary["local_id"])
            check("per_recorder_blob_written",
                  recorder_registry.registry_path().exists() and blob.exists())
            cred = credential_store.load_recorder_credential(primary["local_id"])
            check("per_recorder_blob_round_trip", cred.get("username") == "selftest-one"
                  and cred.get("password") == first_pw)
            check("legacy_credential_retained", credential_store.nvr_credential_path().exists())
            check("no_plaintext_in_blob", first_pw.encode("utf-8") not in blob.read_bytes())
            again = recorder_registry.migrate_legacy_singleton(ini)
            check("re_migration_keeps_stable_id",
                  again and again["local_id"] == primary["local_id"])

            second = recorder_registry.add_recorder(
                display_name="Selftest Recorder 2", url="http://192.0.2.11", driver="auto",
                username="selftest-two", password=second_pw)
            check("second_credential_independent",
                  credential_store.load_recorder_credential(second["local_id"]).get("password")
                  == second_pw
                  and credential_store.load_recorder_credential(primary["local_id"]).get("password")
                  == first_pw)
            base = SimpleNamespace(state_path=data / "agent_state.json",
                                   spool_path=data / "spool.sqlite",
                                   health_store_path=data / "health.sqlite",
                                   last_live_path=data / "last_live.json")
            contexts = recorder_runtime.load_contexts(base)
            check("runtime_loads_every_recorder", sorted(c.local_id for c in contexts)
                  == sorted([primary["local_id"], second["local_id"]]))
            secondary = next(c for c in contexts if c.local_id == second["local_id"])
            check("secondary_state_is_recorder_scoped",
                  Path(secondary.config.spool_path).parent == data / "recorders" / second["local_id"])

            recorder_registry.remove_unbound_recorder(second["local_id"])
            check("unbound_rollback_deletes_its_credential",
                  not credential_store.recorder_credential_path(second["local_id"]).exists()
                  and [r["local_id"] for r in recorder_registry.recorders()] == [primary["local_id"]])

            # First install with two recorders (WP-12), through THIS exe's install code:
            # the second recorder gets its own row and DPAPI blob, both rows are bound
            # (a local stand-in answers the binding call; no network), a Retry reuses the
            # row, and camera choices are stored per recorder.
            class _Binder:
                def __init__(self):
                    self.ids = {}

                def call(self, name, **kw):
                    if name != "wl_sync_recorders":
                        raise AssertionError(name)
                    return {row["local_key"]: self.ids.setdefault(row["local_key"],
                                                                  str(uuid.uuid4()))
                            for row in kw["p_recorders"]}

            third_pw = secrets.token_urlsafe(18)
            entry = {"address": "192.0.2.12", "username": "selftest-three",
                     "password": third_pw, "display_name": "Selftest Recorder 3"}
            proven = {"url": "http://192.0.2.12", "driver": "auto", "serial": "SELFTEST-3",
                      "vendor": None, "model": None, "firmware": None,
                      "channels": [{"channel": "1", "name": "Camera 1"}]}
            third, added_now = backend._stage_additional_recorder(entry, proven)
            check("install_second_recorder_row", added_now and not third["continuity_owner"]
                  and not third["is_primary"] and third["display_name"] == "Selftest Recorder 3")
            binder = _Binder()
            backend._bind_install_recorders(binder, {"agent_id": "selftest",
                                                     "agent_key": "selftest"})
            rows = recorder_registry.recorders()
            check("install_every_recorder_bound", len(rows) == 2
                  and all(r["cloud_recorder_id"] for r in rows)
                  and len({r["cloud_recorder_id"] for r in rows}) == 2)
            check("install_credentials_independent",
                  credential_store.load_recorder_credential(third["local_id"]).get("password")
                  == third_pw
                  and credential_store.load_recorder_credential(primary["local_id"]).get("password")
                  == first_pw)
            again, added_again = backend._stage_additional_recorder(entry, proven)
            check("install_retry_reuses_the_row", not added_again
                  and again["local_id"] == third["local_id"] and again["cloud_recorder_id"])
            backend._save_recorder_camera_profiles(
                third["local_id"], third["display_name"], backend.default_camera_profiles(proven))
            saved = json.loads((data / "recorders" / third["local_id"]
                                / backend.RECORDER_CAMERA_PROFILES_NAME).read_text("utf-8"))
            check("install_profiles_keyed_by_recorder", saved["local_id"] == third["local_id"]
                  and [p["channel"] for p in saved["profiles"]] == ["1"])
            result["ok"] = True
    except BaseException as exc:  # noqa: BLE001 - report every failure as a result
        result["error"] = f"{type(exc).__name__}: {exc}"[:300]
    finally:
        if old_pd is None:
            os.environ.pop("PROGRAMDATA", None)
        else:
            os.environ["PROGRAMDATA"] = old_pd
    return _finish(result_path, result)


def _probe_recorders(contexts: dict, report: list[dict]) -> None:
    """Probe every recorder concurrently through the Agent's own driver path."""
    import threading

    outcome: dict[str, tuple[bool, str]] = {}

    def probe(local_id: str, cfg) -> None:
        driver = None
        try:
            driver, device = backend.core.open_driver(cfg)
            channels = driver.list_channels() or []
            outcome[local_id] = (bool(device) and len(channels) > 0, f"{len(channels)} channel(s)")
        except BaseException as exc:  # noqa: BLE001 - classified, never the raw text (LAN address)
            outcome[local_id] = (False, backend._classify_exception(exc))
        finally:
            if driver is not None:
                try:
                    driver.close()
                except Exception:  # noqa: BLE001
                    pass

    workers = [threading.Thread(target=probe, args=(local_id, ctx.config), daemon=True)
               for local_id, ctx in contexts.items()]
    for worker in workers:
        worker.start()
    stop_at = time.monotonic() + RECORDER_PROBE_SECONDS
    for worker in workers:
        worker.join(max(0.0, stop_at - time.monotonic()))
    for entry in report:
        live, detail = outcome.get(entry["local_id"], (False, "timeout"))
        entry["live"] = bool(live)
        entry["detail"] = detail


def _run_registry_preflight(config_path: Path, *, mode: str,
                            result_path: str | None = None) -> int:
    """Read-only Repair/Upgrade validation of THIS site's recorder registry.

    passive  - live Agent still running: the registry validates, every configured
               recorder credential decrypts and the Agent's own loader builds a context
               for each recorder. No network.
    recorder - live Agent paused: also probes every configured recorder. The continuity
               recorder must answer. Any other recorder that does not is reported, not
               fatal: it is the pre-upgrade baseline the commit gate compares against.
    Never migrates, writes the registry or changes a credential. A site with no registry
    is left to the Agent's own --preflight-existing-site.
    """
    result = {"schema": REGISTRY_RESULT_SCHEMA, "mode": mode, "ok": False,
              "registry": "absent", "recorders": []}
    try:
        if mode not in ("passive", "recorder"):
            raise ValueError(f"unknown preflight mode {mode!r}")
        if recorder_registry.registry_path().exists():
            result["registry"] = "present"
            rows = [row for row in recorder_registry.recorders() if row.get("is_configured")]
            report = []
            for row in rows:
                entry = {"local_id": row["local_id"], "display_name": row["display_name"],
                         "continuity_owner": bool(row.get("continuity_owner")),
                         "is_primary": bool(row.get("is_primary")),
                         "credential": "ok", "live": None, "detail": ""}
                try:
                    credential_store.load_recorder_credential(row["local_id"])
                except Exception as exc:  # noqa: BLE001
                    entry["credential"] = "needs_attention"
                    entry["detail"] = type(exc).__name__
                report.append(entry)
            result["recorders"] = report
            result["recorders_total"] = len(report)
            if any(entry["credential"] != "ok" for entry in report):
                raise RuntimeError("a configured recorder credential cannot be decrypted")
            result["legacy_mirror"] = _legacy_mirror_state(rows)
            if result["legacy_mirror"] == "differs":
                # Reported, not fatal: Repair cannot know which login is right. Re-entering
                # the recorder login in Manage Recorders rewrites both.
                result["warning"] = ("the original recorder's login differs from the copy older "
                                     "WatchLog versions use; re-enter it in Manage Recorders")

            base = backend.core.Config(Path(config_path), read_only_credentials=True)
            contexts = {ctx.local_id: ctx for ctx in recorder_runtime.load_contexts(base)}
            # Each recorder's last-live marker is kept by the multi-recorder runtime whether
            # recovery is on or off (MNVR-040); a single-recorder runtime keeps it only with
            # recovery on. Repair/Upgrade's commit gate reads the protected runtime-health
            # rows, not these files; they are reported for diagnosis only.
            result["live_markers"] = (bool(getattr(base, "recovery_enabled", False))
                                      or len(report) > 1)
            for entry in report:
                entry["live_marker"] = str(contexts[entry["local_id"]].config.last_live_path)
            if mode == "recorder":
                _probe_recorders(contexts, report)
                if not any(entry["continuity_owner"] and entry["live"] for entry in report):
                    raise RuntimeError("the original WatchLog recorder did not answer")
        result["ok"] = True
    except BaseException as exc:  # noqa: BLE001 - includes SystemExit from strict config
        result["error"] = f"{type(exc).__name__}: {exc}"[:300]
    return _finish(result_path, result)


def _legacy_mirror_state(rows: list[dict]) -> str:
    """Does the continuity recorder's login match the legacy singleton copy (nvr_credential)?

    Both are written together (mirror_legacy); a failed restore can leave them different, and
    then a rollback to 5.0.x, or the single-recorder runtime, silently uses the other login
    (credential audit P4-c). matches | differs | absent | unreadable. Read-only."""
    continuity = next((row for row in rows if row.get("continuity_owner")), None)
    if continuity is None:
        return "absent"
    try:
        legacy = credential_store.load_nvr_credential_readonly()
        if legacy is None:
            return "absent"
        current = credential_store.load_recorder_credential(continuity["local_id"])
    except Exception:  # noqa: BLE001 - reported, the per-recorder check above already passed
        return "unreadable"
    same = all(str(legacy.get(key) or "") == str(current.get(key) or "")
               for key in ("username", "password"))
    return "matches" if same else "differs"


def _recorder_blob_names() -> set[str]:
    folder = credential_store.recorder_secrets_dir()
    return {blob.name for blob in folder.glob("*.dpapi")} if folder.exists() else set()


def _undo_registry_staging(keep_blobs: set[str]) -> bool:
    """Remove a registry staged by Repair/Upgrade and the credentials it created. The
    legacy singleton was never touched, so this is the previous working state."""
    path = recorder_registry.registry_path()
    for leftover in (path, path.with_suffix(path.suffix + ".tmp")):
        leftover.unlink(missing_ok=True)
    for name in _recorder_blob_names() - set(keep_blobs):
        (credential_store.recorder_secrets_dir() / name).unlink(missing_ok=True)
    return not path.exists()


def _run_registry_migration(config_path: Path, *, result_path: str | None = None) -> int:
    """Repair/Upgrade step: stage the legacy singleton recorder into the registry.

    recorder_registry.migrate_legacy_singleton reads the legacy credential, creates the
    stable local UUID, writes the per-recorder DPAPI blob and reads it back, publishes the
    registry and re-reads both; this step then proves the Agent's own loader accepts it.
    The legacy watchlog.ini recorder and nvr_credential.dpapi are NOT retired: the 5.1
    runtime still runs a one-recorder site from them, so retirement waits for a release
    whose runtime boots from the registry. Any failure removes what this step created.
    """
    result = {"schema": REGISTRY_RESULT_SCHEMA, "mode": "migrate", "ok": False,
              "migrated": False, "registry": "existing"}
    staged = False
    keep = set()
    try:
        if not recorder_registry.registry_path().exists():
            keep = _recorder_blob_names()
            staged = True
            primary = recorder_registry.migrate_legacy_singleton(Path(config_path))
            if primary is None:
                raise RuntimeError("this site has no legacy recorder to stage")
            result.update(registry="created", migrated=True, local_id=primary["local_id"])
            base = backend.core.Config(Path(config_path), read_only_credentials=True)
            contexts = recorder_runtime.load_contexts(base)
            if [ctx.local_id for ctx in contexts if ctx.continuity_owner] != [primary["local_id"]]:
                raise RuntimeError("the staged registry does not load as the original recorder")
            if not credential_store.load_nvr_credential_readonly():
                raise RuntimeError("the legacy recorder credential was not retained")
        result["ok"] = True
    except BaseException as exc:  # noqa: BLE001
        result["error"] = f"{type(exc).__name__}: {exc}"[:300]
        if staged:
            try:
                result["undone"] = _undo_registry_staging(keep)
            except Exception:  # noqa: BLE001
                result["undone"] = False
    return _finish(result_path, result)


def _run_registry_rollback(local_id: str, *, result_path: str | None = None) -> int:
    """Undo a registry THIS Repair/Upgrade staged, after its payload rollback.

    Only an untouched one-recorder registry holding exactly that unbound recorder is
    removed. Anything else is kept: a recorder bound to a cloud identity is never
    discarded locally, and a recorder added since belongs to the operator.
    """
    result = {"schema": REGISTRY_RESULT_SCHEMA, "mode": "rollback", "ok": False,
              "action": "kept"}
    try:
        rows = recorder_registry.recorders() if recorder_registry.registry_path().exists() else []
        if (len(rows) == 1 and rows[0]["local_id"] == str(local_id)
                and not rows[0].get("cloud_recorder_id")):
            credential_store.delete_recorder_credential(rows[0]["local_id"])
            if _undo_registry_staging(_recorder_blob_names()):
                result.update(ok=True, action="removed")
        elif not rows:
            result.update(ok=True, action="absent")
    except BaseException as exc:  # noqa: BLE001
        result["error"] = f"{type(exc).__name__}: {exc}"[:300]
    return _finish(result_path, result)


# Setup, Site Status and Manage Recorders read the SYSTEM+Administrators-only Secrets
# store and (re)register the SYSTEM background task. A plain Start Menu launch under UAC
# gets a filtered token, so every Secrets read failed with a raw "Access is denied".
ADMIN_REQUIRED_EXIT = 5  # ERROR_ACCESS_DENIED
ADMIN_REQUIRED_MESSAGE = (
    "WatchLog needs administrator permission to open this window.\n\n"
    "Accept the Windows permission prompt, or right-click the WatchLog shortcut "
    "and choose Run as administrator."
)
# Marks the copy started through the permission prompt, so it never relaunches again.
ELEVATED_RELAUNCH_ARG = "--elevated-relaunch"


def _is_elevated() -> bool:
    if os.name != "nt":
        return True
    try:
        import ctypes
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:  # noqa: BLE001 - unknown elevation is treated as not elevated
        return False


def _relaunch_elevated() -> bool:
    """Start this same command again through the Windows permission prompt, marked as
    the relaunched copy."""
    try:
        import ctypes
        import subprocess
        argv = sys.argv[1:] if getattr(sys, "frozen", False) else [
            str(Path(sys.argv[0]).resolve()), *sys.argv[1:]]
        if ELEVATED_RELAUNCH_ARG not in argv:
            argv.append(ELEVATED_RELAUNCH_ARG)
        rc = ctypes.windll.shell32.ShellExecuteW(
            None, "runas", sys.executable, subprocess.list2cmdline(argv), None, 1)
        return int(rc) > 32
    except Exception:  # noqa: BLE001 - declined prompt or no shell: report, never crash
        return False


def _show_admin_required() -> None:
    try:
        import ctypes
        ctypes.windll.user32.MessageBoxW(None, ADMIN_REQUIRED_MESSAGE, "WatchLog", 0x10)
    except Exception:  # noqa: BLE001
        pass


def _admin_required(*, interactive: bool, relaunched: bool = False) -> int:
    """Interactive windows relaunch elevated, once: a relaunched copy that is still not
    elevated (a standard user with UAC turned off gets no administrator token from
    "runas") says so instead of relaunching forever. Installer and CI modes fail closed
    and never detach: their caller waits on THIS process's exit code."""
    if interactive:
        if not relaunched and _relaunch_elevated():
            return 0
        _show_admin_required()
    _emit_line("WatchLog: administrator permission is required.")
    return ADMIN_REQUIRED_EXIT


def main() -> int:
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--config", default="")
    parser.add_argument("--migrate-only", action="store_true")
    parser.add_argument("--status", action="store_true",
                        help="open the WatchLog Site Status window instead of first-run setup")
    parser.add_argument("--version", action="store_true")
    parser.add_argument("--ui-selftest", action="store_true")
    parser.add_argument("--installer-child", action="store_true")
    parser.add_argument("--manage-recorders", action="store_true",
                        help="open post-install CCTV recorder management")
    parser.add_argument("--registry-selftest", action="store_true",
                        help="prove the recorder registry + per-recorder credential path "
                             "in a private ProgramData, without a window")
    parser.add_argument("--existing-site", action="store_true",
                        help="with --registry-selftest: read-only Repair/Upgrade validation "
                             "of this site's recorder registry")
    parser.add_argument("--preflight-mode", choices=("passive", "recorder"), default="passive")
    parser.add_argument("--registry-migrate", action="store_true",
                        help="Repair/Upgrade: stage the legacy recorder into the registry")
    parser.add_argument("--registry-rollback", metavar="LOCAL_ID", default="",
                        help="Repair/Upgrade: undo the registry staged by this repair")
    parser.add_argument("--result-json", default="")
    parser.add_argument("--connected-marker", default="", help=argparse.SUPPRESS)
    parser.add_argument(ELEVATED_RELAUNCH_ARG, dest="elevated_relaunch", action="store_true",
                        help=argparse.SUPPRESS)
    args, _unknown = parser.parse_known_args()
    if args.connected_marker:
        os.environ[backend.CONNECTED_MARKER_ENV] = args.connected_marker
    if args.ui_selftest:
        return _run_ui_selftest(installer_child=args.installer_child)
    if args.version:
        import wl_version  # BUILD_SHA is baked into the frozen Setup UI too (build_info)
        _emit_line(f"watchlog-setup-ui {backend.SETUP_AGENT_VERSION} build_sha={wl_version.BUILD_SHA}")
        return 0
    config_path = Path(args.config) if args.config else Path(sys.executable).resolve().parent / "watchlog.ini"

    # Every mode below touches Secrets or the SYSTEM task.
    if not _is_elevated():
        return _admin_required(interactive=not (
            args.migrate_only or args.registry_selftest or args.registry_migrate
            or args.registry_rollback), relaunched=args.elevated_relaunch)

    if args.registry_selftest:
        if args.existing_site:
            return _run_registry_preflight(config_path, mode=args.preflight_mode,
                                           result_path=args.result_json)
        return _run_registry_selftest(args.result_json)
    if args.registry_migrate:
        return _run_registry_migration(config_path, result_path=args.result_json)
    if args.registry_rollback:
        return _run_registry_rollback(args.registry_rollback, result_path=args.result_json)

    if args.status:
        # Post-install: the same WatchLog app opens into the Site Status / control panel.
        import site_status_gui
        return site_status_gui.main(config_path)

    if args.manage_recorders:
        app = QApplication(sys.argv[:1])
        app.setApplicationName("WatchLog — Manage Recorders")
        app.setStyle("Fusion")
        window = RecorderManagerWindow(config_path)
        window.show()
        app.exec()
        return 0

    if args.migrate_only:
        try:
            backend.migrate_legacy_credentials(config_path)
            return 0
        except Exception:
            return 2

    app = QApplication(sys.argv[:1])
    app.setApplicationName("WatchLog Setup")
    app.setStyle("Fusion")
    window = SetupWindow(config_path, installer_child=args.installer_child)
    window.show()
    app.exec()
    code = window.exit_code
    if args.installer_child:
        # Do not let a stale QThreadPool worker / Qt destructor keep the Windows
        # process handle alive after the installer-child UI has completed. All
        # persistent state is already committed and the background agent is proven.
        os._exit(int(code))
    return code


if __name__ == "__main__":
    code = main()
    if _LOG_HANDLE:
        _LOG_HANDLE.flush()
    raise SystemExit(code)
