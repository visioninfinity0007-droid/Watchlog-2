"""Real Qt recovery controls; synthetic records and no network or service changes."""
import os
import sys
from pathlib import Path
from unittest.mock import patch

import pytest

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
sys.path.insert(0,str(Path(__file__).resolve().parent))
from setup_gui_harness import import_setup_gui


def test_recovery_manager_selection_confirmation_and_busy_guard(tmp_path, monkeypatch):
    from PySide6.QtWidgets import QApplication, QInputDialog, QMessageBox
    from PySide6.QtGui import QCloseEvent
    sg=import_setup_gui()
    app=QApplication.instance() or QApplication(["fixture"])
    # Windows offscreen Qt may not enumerate installed fonts. Register the
    # existing OS fonts locally in this test process, never distribute them.
    if os.name=="nt":
        from PySide6.QtGui import QFontDatabase
        for name in ("segoeui.ttf","segoeuib.ttf"):
            font=Path(os.environ["WINDIR"])/"Fonts"/name
            if font.exists():
                assert QFontDatabase.addApplicationFont(str(font))>=0
    rows=[{"local_id":"fixture-a","display_name":"Recorder A","url":"http://192.0.2.10",
           "is_primary":True,"continuity_owner":True,"is_configured":True,"cloud_linked":True,
           "credential_state":"available","recovery_eligible":True,"strict_recovery_transport":True},
          {"local_id":"fixture-b","display_name":"Recorder B","url":"http://192.0.2.20",
           "is_configured":True,"cloud_linked":True,"credential_state":"available",
           "recovery_eligible":False}]
    monkeypatch.setattr(sg.backend,"list_managed_recorders",lambda _:rows)
    window=sg.RecorderManagerWindow(tmp_path/"watchlog.ini")
    try:
        window.resize(900,600);window.show();app.processEvents()
        assert window.recovery_btn.isEnabled() and window.resume_recovery_btn.isEnabled()
        window.table.selectRow(1);app.processEvents()
        assert not window.recovery_btn.isEnabled() and not window.resume_recovery_btn.isEnabled()
        window.table.selectRow(0);app.processEvents()
        calls=[]
        monkeypatch.setattr(window,"_run_change",lambda *a,**k:calls.append((a,k)))
        with patch.object(QInputDialog,"getText",return_value=("http://192.168.10.21",True)):
            with patch.object(QMessageBox,"question",return_value=QMessageBox.No):
                window.recovery_btn.click()
            assert not calls
            with patch.object(QMessageBox,"question",return_value=QMessageBox.Yes):
                window.recovery_btn.click()
        assert len(calls)==1
        args,kwargs=calls[0]
        assert args[0] is sg.backend.stage_managed_recorder_recovery
        assert args[2:]==("fixture-a","http://192.168.10.21")
        assert "still stopped" in kwargs["success"]
        with patch.object(QMessageBox,"question",return_value=QMessageBox.No):
            window.resume_recovery_btn.click()
        assert len(calls)==1
        with patch.object(QMessageBox,"question",return_value=QMessageBox.Yes):
            window.resume_recovery_btn.click()
        assert calls[1][0][0] is sg.backend.resume_recovered_recorder
        assert calls[1][0][2:]==("fixture-a","http://192.0.2.10")
        window._set_busy(True,"Fixture operation")
        window._selection_changed()
        assert not window.close_btn.isEnabled() and not window.recovery_btn.isEnabled()
        event=QCloseEvent();window.closeEvent(event)
        assert not event.isAccepted()
        window.hide();window._selection_changed()
        assert not window.recovery_btn.isEnabled()
        window._change_failed("Fixture failure")
        assert window.status.text()=="Fixture failure"
        assert window.close_btn.isEnabled()
        event=QCloseEvent();window.closeEvent(event)
        assert event.isAccepted()
        window.show();app.processEvents()
        screenshot=os.environ.get("WL_RECOVERY_QT_SCREENSHOT")
        if screenshot:
            assert window.grab().save(screenshot)
        for button in (window.rename_btn,window.primary_btn,window.enable_btn,
                       window.repair_btn,window.recovery_btn,window.resume_recovery_btn,window.close_btn):
            assert button.geometry().width()>=button.sizeHint().width(),button.text()
    finally:
        window._set_busy(False)
        window.close();app.processEvents()
