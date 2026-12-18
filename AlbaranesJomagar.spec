# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_all, collect_submodules

datas_fitz,    bins_fitz,    hidden_fitz    = collect_all('fitz')
datas_mupdf,   bins_mupdf,   hidden_mupdf   = collect_all('pymupdf')
datas_waitress, bins_waitress, hidden_waitress = collect_all('waitress')

a = Analysis(
    ['server.py'],
    pathex=[],
    binaries=bins_fitz + bins_mupdf + bins_waitress,
    datas=[
        ('templates', 'templates'),
        ('static',   'static'),
        ('prompts',  'prompts'),
        ('version.txt', '.'),   # lo escribe build.ps1; lo lee app.py (_version)
    ] + datas_fitz + datas_mupdf + datas_waitress,
    hiddenimports=[
        'waitress',
        'waitress.runner',
        'waitress.server',
        'waitress.task',
        'waitress.utilities',
        'flask',
        'flask.templating',
        'openai',
        'pydantic',
        'pydantic.v1',
        'dotenv',
        'requests',
        'urllib3',
        'urllib3.exceptions',
    ] + hidden_fitz + hidden_mupdf + hidden_waitress + collect_submodules('openai'),
    hookspath=[],
    runtime_hooks=[],
    excludes=['tkinter', 'matplotlib', 'numpy', 'pandas'],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='AlbaranesJomagar',
    debug=False,
    strip=False,
    upx=False,
    console=True,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    name='AlbaranesJomagar',
)
