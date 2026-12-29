#!/usr/bin/env python3
"""EXVS2MODTOOLS 一键打包脚本（PyInstaller onefile + windowed）。

用法（必须用带 tkinter 的 Python 3.13，且已 pip install pyinstaller）：
    "C:\\Users\\25796\\AppData\\Local\\Programs\\Python\\Python313\\python.exe" build_exe.py

产物：dist/EXVS2MODTOOLS.exe
"""
import os
import shutil
import subprocess
import sys

ROOT = os.path.dirname(os.path.abspath(__file__))
APP = os.path.join(ROOT, "app")
DIST = os.path.join(ROOT, "dist")
BUILD = os.path.join(ROOT, "build")
ICON = os.path.join(APP, "exvsmod.ico")

HIDDEN_IMPORTS = [
    "msclang", "msclang_msc", "xml_info", "exvs_native_truth",
    "msc_core", "msc_core_ref_only", "pycparser", "camera", "preview",
]


def main():
    # 清理 app 下的 __pycache__，避免被打进包里
    for dp, dns, _ in os.walk(APP):
        for d in list(dns):
            if d == "__pycache__":
                shutil.rmtree(os.path.join(dp, d), ignore_errors=True)
                dns.remove(d)

    # --specpath 不是当前目录时，--add-data 必须用绝对路径
    cmd = [
        sys.executable, "-m", "PyInstaller", "--noconfirm", "--onefile", "--windowed",
        "--name", "EXVS2MODTOOLS",
        "--icon", ICON,
        "--specpath", BUILD,
        "--distpath", DIST,
        "--workpath", os.path.join(BUILD, "work"),
        "--add-data", APP + "/web;web",
        "--add-data", APP + "/data;data",
        "--add-data", APP + "/tools;tools",
        "--add-data", APP + "/pycparser;pycparser",
    ]
    for m in HIDDEN_IMPORTS:
        cmd += ["--hidden-import", m]
    cmd.append(os.path.join(APP, "server.py"))

    print("RUN:", " ".join(cmd), flush=True)
    r = subprocess.run(cmd, cwd=ROOT)
    if r.returncode != 0:
        sys.exit(r.returncode)

    exe = os.path.join(DIST, "EXVS2MODTOOLS.exe")
    print("\nDONE:", exe, os.path.getsize(exe), "bytes")
    print("自检: 双击 exe 或运行  EXVS2MODTOOLS.exe --selftest  ，结果在 %APPDATA%\\EXVSMOD\\selftest.json")


if __name__ == "__main__":
    main()
