"""Bundle the shared collector and Android UI; no credentials enter the bundle."""
from pathlib import Path
ROOT = Path(__file__).resolve().parents[1]
HEADER = '''// ==UserScript==
// @name         燕园课表同步
// @namespace    https://github.com/Lynn07160419/pku-free-classrooms
// @version      1.1.0
// @description  按日期采集北大门户完整教室课表，上传到自己的查询服务器
// @match        https://portal.pku.edu.cn/publicQuery/*
// @connect      39.96.206.228
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @run-at       document-idle
// @noframes
// ==/UserScript==
'''

def build():
    return HEADER + '\n(()=>{\n"use strict";\n' + (ROOT/'extension/collector-core.js').read_text() + '\n' + (ROOT/'mobile/sync-ui.js').read_text() + '\n})();\n'

if __name__ == '__main__':
    target=ROOT/'site/dist/downloads/pku-classrooms.user.js'
    target.parent.mkdir(parents=True,exist_ok=True)
    target.write_text(build())
    (ROOT/'extension/collect.js').write_text((ROOT/'extension/collector-core.js').read_text()+'\n'+(ROOT/'extension/collect-bridge.js').read_text())
    print('Built mobile userscript and Chrome content script')
