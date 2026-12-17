/* magpie 连接器 —— 客户端：一个设置页 + 一条侧边栏额度条。
 * 全部用 h() 写，没有 JSX；样式走 dsh 的 --dsw-alias-* token，按钮严格照 ModelsSection 的规范。 */
window.__ModuleLoader__.load({
  id: 'dsh-magpie-connector',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useRef } = React

    const API = '/api/magpie-connector'
    const LEASE = Symbol.for('dsh-magpie-connector.ui-lease')
    const REFRESH = 'magpie-connector:refresh'
    const COLLAPSE_KEY = 'dsh-magpie-connector.dock-collapsed'
    const SIZE_KEY = 'dsh-magpie-connector.quota-height'
    /* `codex-color`（随插件打包）和 `file:<hash|供应商id>.<ext>`（用户自己传的）都算有图标。 */
    const ICON_NAME = /^(?:[a-z0-9][a-z0-9-]{0,40}|file:[a-z0-9][a-z0-9-]{0,63}\.(?:svg|png|webp|jpe?g))$/i

    const ROUTE_LABEL = { group: '路由组', agent: '自动选路', auto: '自动发现', direct: '直连上游' }

    /* ------------------------------------------------------------ css */
    const CSS = `
.mgc{color:var(--dsw-alias-label-primary);font-size:14px;line-height:22px}
.mgc *{box-sizing:border-box}
.mgc-wrap{display:flex;flex-direction:column;gap:12px;padding:4px 0 28px}
.mgc-head{display:flex;align-items:center;gap:10px}
.mgc-logo{width:28px;height:28px;border-radius:8px;flex:none;display:block;box-shadow:0 1px 3px rgba(0,0,0,.16);background:#f7f8fa center/contain no-repeat;background-image:url(data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI1MTAiIGhlaWdodD0iNjAwIiB2aWV3Qm94PSItMSAtOCAyNS41IDMwIiBmaWxsPSIjMTAxMDEwIj4KPHRpdGxlPumyuOiDjOS4iueahOWWnOm5iiDCtyBEZWVwU2VlayBIYXJuZXNzIMOXIE1hZ3BpZTwvdGl0bGU+CjxnIGlkPSJtYWdwaWUiIHRyYW5zZm9ybT0idHJhbnNsYXRlKDE0LjYgLTguNCkgc2NhbGUoLS4zMCAuMzApIj48cGF0aCBmaWxsLXJ1bGU9ImV2ZW5vZGQiIGQ9Ik0xLjUgNS41IFE1LjkgNi43IDkuMSAxNC40IFExMS43IDIwIDE2IDIwLjkgQzIyIDE3LjMgMjMgMTYuMiAyNS4zIDExLjggQzI4IDYuMSAzMy45IDUgMzggOS40IFE0MS42IDEwIDQzLjQgMTEuNSBDMzcuNCAxMi4xIDM1LjUgMTMuNiAzNy44IDE4LjEgQzQyLjUgMjguNCAzMy45IDM5LjUgMjQuMiAzOC42IEMxNi44IDM4LjIgMTUuNCAzMS43IDkgMzEuNiBRMTAgMzAuOCAxMiAzMC4xIEw3LjcgMzEgUTkuNSAyNyAxMy43IDIzLjEgTDEwLjUgMjUuNSBDNy4zIDE5LjIgLjQgMTkuNiAuNSAxNC4yIEw4LjkgMjAgUS4xIDEyLjYgLjYgOS43IEw5IDE4LjEgUS0uMiA3LjggMS41IDUuNSBaCk0xNSAyNSBDMTguMSAyMCAyMy41IDE2LjUgMjcuNSAxNi44IEMzMS40IDE3LjIgMjkuNCAyMC41IDI1IDIyLjEgUTIxIDIzLjUgMTUgMjUgWgpNMzAuMSAyMCBDMjcuOCAyNi44IDIyLjIgMjguOSAxNy40IDMxLjEgQzEzLjYgMzMgMjAuMyAzNy42IDI1LjMgMzcuNiBDMzEuNCAzNy42IDM2LjkgMzIuNiAzNy44IDI1LjkgUTMyLjkgMjUuMiAzMC4xIDIwIFoKTTMzLjIgMTAgYS43MiAuNzIgMCAxIDAgMS40NCAwIGEuNzIgLjcyIDAgMSAwIC0xLjQ0IDBaIi8+PC9nPgo8cGF0aCBkPSJNNi4xMiAyLjk0IDUuNyA0Ljg1IE04LjE3IDIuNzkgNy44NCA0LjgiIGZpbGw9Im5vbmUiIHN0cm9rZT0iIzEwMTAxMCIgc3Ryb2tlLXdpZHRoPSIuNDMiLz4KPGcgaWQ9Imhhcm5lc3MiPjxwYXRoIGQ9Ik0yMy4wNTg0IDQuOTUyMTVDMjIuODEyOSA0LjgzMjE1IDIyLjcwNzQgNS4wNjExNiAyMi41NjM5IDUuMTc3MTZDMjIuNTE0OSA1LjIxNDY2IDIyLjQ3MzQgNS4yNjM2NiAyMi40MzE5IDUuMzA4NjZDMjIuMDczNCA1LjY5MTY3IDIxLjY1NDMgNS45NDMxOCAyMS4xMDczIDUuOTEzMThDMjAuMzA3MyA1Ljg2ODE4IDE5LjYyNDMgNi4xMTk2OSAxOS4wMjAzIDYuNzMxNzFDMTguODkxOCA1Ljk3NzE4IDE4LjQ2NTIgNS41MjY2NyAxNy44MTYyIDUuMjM3NjZDMTcuNDc2NyA1LjA4NzY2IDE3LjEzMzIgNC45MzcxNSAxNi44OTUyIDQuNjEwNjRDMTYuNzI5MiA0LjM3ODE0IDE2LjY4MzcgNC4xMTkxMyAxNi42MDA3IDMuODYzNjJDMTYuNTQ3NyAzLjcwOTYyIDE2LjQ5NTIgMy41NTIxMSAxNi4zMTc3IDMuNTI1NjFDMTYuMTI1MiAzLjQ5NTYxIDE2LjA0OTcgMy42NTcxMSAxNS45NzQyIDMuNzkyMTJDMTUuNjcyMiA0LjM0NDEzIDE1LjU1NTIgNC45NTIxNSAxNS41NjY3IDUuNTY4MTdDMTUuNTkzMiA2Ljk1MzcxIDE2LjE3ODIgOC4wNTcyNSAxNy4zNDA3IDguODQyMjdDMTcuNDcyNyA4LjkzMjI3IDE3LjUwNjcgOS4wMjIyNyAxNy40NjUyIDkuMTUzNzhDMTcuMzg1NyA5LjQyNDI5IDE3LjI5MTcgOS42ODY3OSAxNy4yMDg3IDkuOTU3M0MxNy4xNTU3IDEwLjEyOTggMTcuMDc2NyAxMC4xNjc4IDE2Ljg5MTcgMTAuMDkyM0MxNi4yNTM3IDkuODI1OCAxNS43MDI3IDkuNDMxMjkgMTUuMjE1NiA4Ljk1NDc3QzE0LjM4OTEgOC4xNTUyNSAxMy42NDE2IDcuMjcyNzIgMTIuNzA5NiA2LjU4MTdDMTIuNDkwNiA2LjQyMDIgMTIuMjcxNiA2LjI3MDE5IDEyLjA0NSA2LjEyNzE5QzExLjA5NCA1LjIwMzY2IDEyLjE2OTYgNC40NDUxNCAxMi40MTg2IDQuMzU1MTNDMTIuNjc5MSA0LjI2MTEzIDEyLjUwOTEgMy45MzgxMiAxMS42Njc1IDMuOTQyMTJDMTAuODI2IDMuOTQ1NjIgMTAuMDU2IDQuMjI3NjMgOS4wNzQ0NiA0LjYwMzE0QzguOTMwOTYgNC42NTk2NCA4Ljc3OTk1IDQuNzAwNjUgOC42MjU0NSA0LjczNDY1QzcuNzM0OTIgNC41NjU2NCA2LjgwOTg5IDQuNTI4MTQgNS44NDM4NiA0LjYzNzE0QzQuMDI0ODEgNC44Mzk2NSAyLjU3MTc3IDUuNjk5NjcgMS41MDM3MyA3LjE2NzcyQzAuMjIwNjk0IDguOTMyMjcgLTAuMDgxMzE0OCAxMC45MzczIDAuMjg4MTk2IDEzLjAyODRDMC42NzY3MDggMTUuMjMyNSAxLjgwMTc0IDE3LjA1NyAzLjUzMDI5IDE4LjQ4MzZDNS4zMjI4NSAxOS45NjI2IDcuMzg3NDEgMjAuNjg3NiA5Ljc0Mjk4IDIwLjU0ODZDMTEuMTczNSAyMC40NjYxIDEyLjc2NjEgMjAuMjc0NiAxNC41NjI2IDE4Ljc1NDFDMTUuMDE1NiAxOC45Nzk2IDE1LjQ5MTIgMTkuMDY5NiAxNi4yNzk3IDE5LjEzNzFDMTYuODg3MiAxOS4xOTM2IDE3LjQ3MjIgMTkuMTA3MSAxNy45MjUyIDE5LjAxMzFDMTguNjM0NyAxOC44NjMxIDE4LjU4NTcgMTguMjA2MSAxOC4zMjkyIDE4LjA4NTVDMTYuMjQ5NyAxNy4xMTcgMTYuNzA2MiAxNy41MTEgMTYuMjkxMiAxNy4xOTJDMTcuMzQ3NyAxNS45NDIgMTguOTYxOCAxMy43MTk5IDE5LjQ1OTggMTAuNjk0M0MxOS41MDg4IDEwLjM2MDMgMTkuNTcxMyA5Ljg4OTggMTkuNTYzOCA5LjYxOTI5QzE5LjU1OTggOS40NTQyOSAxOS41OTc4IDkuMzkwMjkgMTkuNzg2MyA5LjM3MTI5QzIwLjMwNzMgOS4zMTEyOCAyMC44MTI4IDkuMTY4NzggMjEuMjc3MyA4LjkxMzI3QzIyLjYyNDkgOC4xNzcyNSAyMy4xNjg0IDYuOTY4MjEgMjMuMjk2NCA1LjUxOTE3QzIzLjMxNTQgNS4yOTc2NiAyMy4yOTI0IDUuMDY4NjYgMjMuMDU4NCA0Ljk1MjE1Wk0xMS4zMTY1IDE3Ljk5NTVDOS4zMDA5NyAxNi40MTEgOC4zMjM0NCAxNS44ODk1IDcuOTE5OTIgMTUuOTEyQzcuNTQyNDEgMTUuOTM0NSA3LjYxMDQyIDE2LjM2NjUgNy42OTM0MiAxNi42NDhDNy43ODA0MiAxNi45MjYgNy44OTM0MiAxNy4xMTc1IDguMDUxOTMgMTcuMzYxNUM4LjE2MTQzIDE3LjUyMyA4LjIzNjk0IDE3Ljc2MyA3Ljk0MjQzIDE3Ljk0MzVDNy4yOTM0MSAxOC4zNDUxIDYuMTY0ODcgMTcuODA4NSA2LjExMTg3IDE3Ljc4MkM0Ljc5ODMzIDE3LjAwODUgMy43MDAzIDE1Ljk4NzUgMi45MjYyOCAxNC41OTA5QzIuMTc4NzUgMTMuMjQ2OSAxLjc0NDc0IDExLjgwNDkgMS42NzMyNCAxMC4yNjU4QzEuNjU0MjQgOS44OTQzIDEuNzYzNzQgOS43NjI4IDIuMTMzNzUgOS42OTUyOUMyLjYyMDc3IDkuNjA1MjkgMy4xMjI3OCA5LjU4NjI5IDMuNjA5MyA5LjY1Nzc5QzUuNjY2MzYgOS45NTgzIDcuNDE3NDEgMTAuODc3OCA4Ljg4NTQ1IDEyLjMzNDlDOS43MjM0OCAxMy4xNjQ0IDEwLjM1NzUgMTQuMTU1OSAxMS4wMTA1IDE1LjEyNDVDMTEuNzA1IDE2LjE1MyAxMi40NTIxIDE3LjEzMyAxMy40MDM2IDE3LjkzNjVDMTMuNzM5NiAxOC4yMTgxIDE0LjAwNzYgMTguNDMyMSAxNC4yNjQxIDE4LjU5MDFDMTMuNDkwNiAxOC42NzY2IDEyLjE5OTYgMTguNjk1MSAxMS4zMTY1IDE3Ljk5NjVWMTcuOTk1NVpNMTIuMjgyNiAxMS43ODE5QzEyLjI4MjYgMTEuNjE2OSAxMi40MTQ2IDExLjQ4NTMgMTIuNTgwNiAxMS40ODUzQzEyLjYxODEgMTEuNDg1MyAxMi42NTIxIDExLjQ5MjggMTIuNjgyNiAxMS41MDM4QzEyLjcyNDEgMTEuNTE4OCAxMi43NjIxIDExLjU0MTQgMTIuNzkyMSAxMS41NzU0QzEyLjg0NTEgMTEuNjI3OSAxMi44NzUxIDExLjcwMjkgMTIuODc1MSAxMS43ODE5QzEyLjg3NTEgMTEuOTQ2OSAxMi43NDMxIDEyLjA3ODQgMTIuNTc3MSAxMi4wNzg0QzEyLjQxMTEgMTIuMDc4NCAxMi4yODI2IDExLjk0NjkgMTIuMjgyNiAxMS43ODE5Wk0xNS4yODMxIDEzLjMyMDlDMTUuMDkwNiAxMy4zOTk5IDE0Ljg5ODEgMTMuNDY3NCAxNC43MTMxIDEzLjQ3NDlDMTQuNDI2MSAxMy40ODk5IDE0LjExMzEgMTMuMzczNCAxMy45NDMxIDEzLjIzMDlDMTMuNjc5MSAxMy4wMDk0IDEzLjQ5MDEgMTIuODg1NCAxMy40MTExIDEyLjQ5ODlDMTMuMzc3MSAxMi4zMzM5IDEzLjM5NjEgMTIuMDc4NCAxMy40MjYxIDExLjkzMTlDMTMuNDk0MSAxMS42MTY0IDEzLjQxODYgMTEuNDEzOCAxMy4xOTYxIDExLjIyOThDMTMuMDE1MSAxMS4wNzk4IDEyLjc4NDYgMTEuMDM4MyAxMi41MzE2IDExLjAzODNDMTIuNDM3MSAxMS4wMzgzIDEyLjM1MDYgMTAuOTk2OCAxMi4yODYxIDEwLjk2MzNDMTIuMTgwNiAxMC45MTA4IDEyLjA5MzYgMTAuNzc5MyAxMi4xNzY2IDEwLjYxNzhDMTIuMjAzMSAxMC41NjUzIDEyLjMzMTYgMTAuNDM3OCAxMi4zNjE2IDEwLjQxNTNDMTIuNzA1MSAxMC4yMTk4IDEzLjEwMTEgMTAuMjgzOCAxMy40Njc2IDEwLjQzMDNDMTMuODA3MSAxMC41NjkzIDE0LjA2NDEgMTAuODI0MyAxNC40MzM2IDExLjE4NDhDMTQuODExMSAxMS42MjA0IDE0Ljg3OTEgMTEuNzQwNCAxNS4wOTQxIDEyLjA2NzRDMTUuMjY0MSAxMi4zMjI5IDE1LjQxODYgMTIuNTg1NCAxNS41MjQ3IDEyLjg4NTlDMTUuNTg4NyAxMy4wNzM0IDE1LjUwNTcgMTMuMjI2OSAxNS4yODMxIDEzLjMyMDlaIi8+PC9nPgo8L3N2Zz4=)}
.mgc-title{font-size:16px;line-height:24px;font-weight:600}
.mgc-sub{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary))}
.mgc-tabs{display:flex;flex-wrap:wrap;gap:4px}
.mgc-tab{height:32px;padding:0 12px;border:none;border-radius:var(--dsw-radius-md,8px);background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:14px;line-height:22px;cursor:pointer}
.mgc-tab:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.10))}
.mgc-tab[aria-selected="true"]{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.14));color:var(--dsw-alias-label-primary);font-weight:500}
.mgc-card{display:flex;flex-direction:column;gap:12px;padding:12px 14px;border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl,12px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1))}
.mgc-card-h{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
.mgc-card-t{font-size:14px;line-height:22px;font-weight:500}
.mgc-card-x{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.mgc-note{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary,var(--dsw-alias-label-secondary));overflow-wrap:anywhere}
.mgc-note-warn{color:var(--dsw-alias-state-warn-label,var(--dsw-alias-state-warn-primary))}
.mgc-note-ok{color:var(--dsw-alias-state-success-primary)}
.mgc-note-err{color:var(--dsw-alias-state-error-primary)}
.mgc-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:36px;padding:0 14px;border:none;border-radius:var(--dsw-radius-md,8px);font:inherit;font-size:14px;line-height:22px;cursor:pointer;white-space:nowrap}
.mgc-btn:focus-visible,.mgc-tab:focus-visible,.mgc-input:focus-visible,.mgc-textarea:focus-visible,.mgc-switch:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.mgc-btn-primary{background:var(--dsw-alias-button-primary-fill,var(--dsw-alias-brand-primary));color:var(--dsw-alias-label-primary-foreground,#fff)}
.mgc-btn-primary:hover{opacity:.88}
.mgc-btn-ghost{background:transparent;color:var(--dsw-alias-label-primary);border:.5px solid var(--dsw-alias-border-l3)}
.mgc-btn-ghost:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.10))}
.mgc-btn-danger{background:transparent;color:var(--dsw-alias-state-error-primary);border:.5px solid var(--dsw-alias-border-l3)}
.mgc-btn-danger:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.10))}
.mgc-btn-sm{height:28px;padding:0 10px;font-size:12px;line-height:18px}
.mgc-btn[disabled]{opacity:.45;cursor:not-allowed}
.mgc-field{display:flex;flex-direction:column;gap:6px}
.mgc-label{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.mgc-input,.mgc-textarea{width:100%;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-1,transparent);color:var(--dsw-alias-label-primary);font:inherit;font-size:14px;line-height:22px}
.mgc-input{height:36px;padding:0 12px}
.mgc-textarea{min-height:120px;padding:8px 12px;resize:vertical;font-family:var(--dsw-font-mono,ui-monospace,Menlo,Consolas,monospace);font-size:12px;line-height:18px}
.mgc-row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.mgc-split{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}
.mgc-auto-field{display:flex;align-items:center;gap:8px;min-width:0;white-space:nowrap}
.mgc-auto-controls{display:grid;grid-template-columns:auto 150px minmax(180px,1fr);align-items:center;gap:12px}
.mgc-auto-field .mgc-input{min-width:0}
.mgc-auto-head-actions{display:flex;align-items:center;gap:8px;white-space:nowrap}
.mgc-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px}
.mgc-stat{display:flex;flex-direction:column;gap:2px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l1);border-radius:var(--dsw-radius-lg,10px)}
.mgc-stat-k{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.mgc-stat-v{font-size:14px;line-height:22px;font-weight:500;overflow-wrap:anywhere}
.mgc-list{display:flex;flex-direction:column}
.mgc-item{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 0;border-top:.5px solid var(--dsw-alias-border-l1)}
.mgc-item:first-child{border-top:none}
.mgc-item-main{display:flex;flex-direction:column;gap:4px;min-width:0;flex:1}
.mgc-item-name{font-size:14px;line-height:22px;font-weight:500;overflow-wrap:anywhere}
.mgc-item-id{font-family:var(--dsw-font-mono,ui-monospace,Menlo,Consolas,monospace);font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.mgc-item-acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:none}
.mgc-badges{display:flex;flex-wrap:wrap;gap:6px}
.mgc-badge{display:inline-flex;align-items:center;height:20px;padding:0 6px;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xs,4px);font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.mgc-badge-ok{color:var(--dsw-alias-state-success-primary);border-color:currentColor}
.mgc-badge-warn{color:var(--dsw-alias-state-warn-primary);border-color:currentColor}
.mgc-skill-acts{align-self:center}
.mgc-pre{margin:0;padding:10px 12px;max-height:340px;overflow:auto;border-radius:var(--dsw-radius-md,8px);background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.08));font-family:var(--dsw-font-mono,ui-monospace,Menlo,Consolas,monospace);font-size:12px;line-height:18px;white-space:pre-wrap;overflow-wrap:anywhere}
.mgc-empty{padding:16px 0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary)}
.mgc-bar{height:6px;border-radius:3px;background:rgba(127,127,127,.18);overflow:hidden}
.mgc-bal-cap{min-height:18px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.mgc-bar>i{display:block;height:100%;border-radius:3px;background:currentColor}
.mgc-tone-ok{color:var(--dsw-alias-state-success-primary)}
.mgc-tone-warn{color:var(--dsw-alias-state-warn-primary)}
.mgc-tone-err{color:var(--dsw-alias-state-error-primary)}
.mgc-switch{display:inline-flex;align-items:center;gap:8px;padding:0;border:none;background:transparent;color:inherit;font:inherit;cursor:pointer}
.mgc-switch-track{position:relative;width:34px;height:20px;border-radius:10px;background:rgba(127,127,127,.35);transition:background .15s}
.mgc-switch[aria-checked="true"] .mgc-switch-track{background:var(--dsw-alias-state-success-primary,#16a34a)}
.mgc-switch-knob{position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:#fff;transition:transform .15s}
.mgc-switch[aria-checked="true"] .mgc-switch-knob{transform:translateX(14px)}
.mgc-quota-wrap{display:flex;flex-direction:column;gap:6px;width:100%;min-width:0}
/* The shell puts one [data-slot] box per slot inside the New-session flex row; ours must
   span that row, or the card and the button would share it side by side. */
[data-slot="sidebar.session.action"]{display:block;flex:1 1 100%;min-width:0}
.mgc-quota{flex:none;min-width:0;display:flex;flex-direction:column;gap:6px;padding:7px 8px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg,10px);background:var(--dsw-alias-bg-layer-2,transparent)}
.mgc-quota-h{display:flex;align-items:center;gap:6px;min-width:0}
.mgc-quota-t{font-size:13px;line-height:18px;color:var(--dsw-alias-label-secondary);flex:1;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.mgc-quota-v{font-size:13px;line-height:18px;font-weight:600;font-variant-numeric:tabular-nums;white-space:nowrap}
.mgc-quota-bar{position:relative;flex:1;height:6px;min-width:0;border-radius:3px;background:var(--dsw-alias-bg-layer-2);overflow:hidden}
.mgc-quota-bar-fill{position:absolute;top:0;left:0;height:100%;border-radius:3px;background:var(--dsw-alias-brand-primary)}
.mgc-quota-bar-fill.is-warn{background:var(--dsw-alias-state-warn-primary)}
.mgc-quota-bar-fill.is-err{background:var(--dsw-alias-state-error-primary)}
.mgc-quota-v.ok{color:var(--dsw-alias-state-success-primary)}
.mgc-quota-v.warn{color:var(--dsw-alias-state-warn-primary)}
.mgc-quota-v.err{color:var(--dsw-alias-state-error-primary)}
.mgc-quota-b{display:flex;flex-direction:column;gap:5px;overflow-y:auto;overscroll-behavior:contain}
.mgc-quota-grip{height:9px;margin:2px -2px -4px;display:flex;align-items:center;justify-content:center;cursor:ns-resize;touch-action:none;border-radius:var(--dsw-radius-xs)}
.mgc-quota-grip::before{content:'';width:26px;height:3px;border-radius:2px;background:var(--dsw-alias-border-l2)}
.mgc-quota-grip:hover::before,.mgc-quota-grip.active::before{background:var(--dsw-alias-brand-primary)}
.mgc-quota-grip.active{background:var(--dsw-alias-interactive-bg-hover)}
.mgc-quota-row{display:flex;flex-direction:column;gap:3px;min-width:0;font-size:12px;line-height:16px}
.mgc-quota-line{display:flex;align-items:baseline;gap:6px;min-width:0}
.mgc-quota-head{display:flex;align-items:center;gap:6px;min-width:0}
.mgc-quota-n{flex:1 1 4ch;min-width:2ch;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--dsw-alias-label-primary,var(--dsw-alias-label-secondary))}
.mgc-quota-a{flex:none;font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.mgc-quota-win{display:flex;flex-direction:column;gap:2px;min-width:0}
.mgc-quota-barline{display:flex;align-items:center;gap:6px;min-width:0}
.mgc-quota-barline .mgc-quota-bar{flex:1;width:auto}
.mgc-quota-ico{width:14px;height:14px;flex:none;border-radius:3px;object-fit:contain}
.mgc-quota-ico-ph{display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;flex:none;border-radius:3px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.16));color:var(--dsw-alias-label-secondary);font-size:9px;line-height:1;font-weight:600}
.mgc-mode-btn{height:22px;padding:0 8px;border:.5px solid var(--dsw-alias-border-l3);border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:11px;line-height:16px;cursor:pointer}
.mgc-mode-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary)}
@keyframes mgc-spin{to{transform:rotate(360deg)}}
.mgc-icon-btn{display:inline-flex;flex:none;align-items:center;justify-content:center;width:22px;height:22px;padding:0;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;cursor:pointer}
.mgc-icon-btn:hover{background:var(--dsw-alias-interactive-bg-hover,rgba(127,127,127,.12));color:var(--dsw-alias-label-primary)}
.mgc-icon-btn:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
.mgc-icon-btn:disabled{cursor:default;opacity:.45}
.mgc-icon-btn svg{width:14px;height:14px;display:block}
.mgc-icon-btn.is-busy svg{animation:mgc-spin 800ms linear infinite}
@media (prefers-reduced-motion:reduce){.mgc-icon-btn.is-busy svg{animation-duration:2400ms}}
.mgc-quota{position:relative}
.mgc-quota-flash{position:absolute;inset:0;z-index:2;display:flex;align-items:center;justify-content:center;padding:0 6px;pointer-events:none}
.mgc-quota-flash span{display:inline-flex;align-items:center;gap:8px;max-width:100%;padding:10px 12px;border-radius:var(--dsw-radius-lg,12px);background:var(--dsw-alias-toast-bg,var(--dsw-alias-bg-layer-2,#fff));color:var(--dsw-alias-toast-label,var(--dsw-alias-label-primary));box-shadow:var(--dsw-shadow-lv3,0 6px 16px rgba(0,0,0,.18));font-size:13px;line-height:20px;white-space:nowrap;overflow:hidden;animation:mgc-flash-in .16s ease-out;transition:opacity .15s ease-out}
.mgc-quota-flash.is-leaving span{opacity:0}
.mgc-quota-flash svg{width:14px;height:14px;flex:none;color:var(--dsw-alias-state-warn-label,var(--dsw-alias-label-secondary))}
.mgc-quota-flash span.ok svg{color:var(--dsw-alias-state-success-primary,var(--dsw-alias-label-secondary))}
.mgc-quota-flash span.err svg{color:var(--dsw-alias-state-error-primary,var(--dsw-alias-label-secondary))}
@keyframes mgc-flash-in{0%{opacity:0;transform:translateY(-4px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.mgc-quota-flash span{animation:none;transition:none}}
.mgc-quota-wn{flex:none;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.mgc-quota-p{font-size:11px;line-height:16px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary);min-width:32px;text-align:right;white-space:nowrap;margin-left:auto}
.mgc-quota-p.ok{color:var(--dsw-alias-state-success-primary)}
.mgc-quota-p.warn{color:var(--dsw-alias-state-warn-primary)}
.mgc-quota-p.err{color:var(--dsw-alias-state-error-primary)}
.mgc-seg{display:inline-flex;padding:2px;gap:2px;border-radius:8px;background:var(--dsw-alias-bg-layer-2,rgba(127,127,127,.10))}
.mgc-seg-btn{height:26px;padding:0 10px;border:none;border-radius:6px;background:transparent;color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;line-height:18px;cursor:pointer}
.mgc-seg-btn[aria-selected="true"]{background:var(--dsw-alias-bg-layer-1,var(--dsw-alias-settings-card-fill,#fff));color:var(--dsw-alias-label-primary);font-weight:500}
`

    let styleMounted = false
    function mountStyle() {
      if (styleMounted || typeof document === 'undefined') return
      const node = document.createElement('style')
      node.setAttribute('data-mgc', '1')
      node.textContent = CSS
      document.head.appendChild(node)
      styleMounted = true
    }

    /* ----------------------------------------------------------- utils */
    async function api(path, body) {
      let response
      try {
        response = await fetch(API + path, {
          method: body ? 'POST' : 'GET',
          headers: body ? { 'content-type': 'application/json' } : undefined,
          body: body ? JSON.stringify(body) : undefined,
        })
      } catch (error) {
        throw new Error('连不上本地宿主：' + (error && error.message ? error.message : String(error)))
      }
      let payload
      try {
        payload = await response.json()
      } catch {
        throw new Error('宿主返回的不是 JSON（HTTP ' + response.status + '）')
      }
      if (!payload || payload.ok !== true) {
        throw new Error(payload && payload.error ? payload.error : '请求失败（HTTP ' + response.status + '）')
      }
      return payload
    }

    function fmtTokens(value) {
      const n = Number(value)
      if (!Number.isFinite(n) || n <= 0) return ''
      if (n >= 1000000) return (n % 1000000 === 0 ? n / 1000000 : (n / 1000000).toFixed(1)) + 'M'
      if (n >= 1000) return Math.round(n / 1000) + 'K'
      return String(n)
    }

    function fmtReset(value) {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return String(value)
      const pad = (n) => String(n).padStart(2, '0')
      return pad(date.getMonth() + 1) + '-' + pad(date.getDate()) + ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes())
    }

    function toneOf(remaining) {
      if (typeof remaining !== 'number') return ''
      if (remaining <= 15) return 'mgc-tone-err'
      if (remaining <= 40) return 'mgc-tone-warn'
      return 'mgc-tone-ok'
    }

    function parseArtifacts(raw) {
      const rows = []
      const pattern = /^-\s+(.+?)\s+—\s+(\S+)\s+\(id\s+([^,\s]+),\s*version\s+(\d+)/
      for (const line of String(raw || '').split(/\r?\n/)) {
        const hit = pattern.exec(line.trim())
        if (hit) rows.push({ title: hit[1], address: hit[2], id: hit[3], version: Number(hit[4]) })
      }
      return rows
    }

    function useNotice() {
      const [notice, setNotice] = useState(null)
      const say = useCallback((text, tone) => {
        setNotice(text ? { text, tone: tone || 'ok' } : null)
      }, [])
      return [notice, say]
    }

    /* ------------------------------------------------------- primitives */
    function Card({ title, actions, children }) {
      const head = title || actions
        ? h('div', { className: 'mgc-card-h' }, h('div', { className: 'mgc-card-t' }, title || ''), h('div', { className: 'mgc-card-x' }, actions || null))
        : null
      return h('div', { className: 'mgc-card' }, head, children)
    }

    function Btn({ children, onClick, variant, size, disabled, title, type, ariaLabel }) {
      const cls = 'mgc-btn' + (variant ? ' mgc-btn-' + variant : ' mgc-btn-ghost') + (size === 'sm' ? ' mgc-btn-sm' : '')
      return h('button', { type: type || 'button', className: cls, onClick, disabled, title, 'aria-label': ariaLabel }, children)
    }

    function Badge({ text, tone }) {
      return h('span', { className: 'mgc-badge' + (tone ? ' mgc-badge-' + tone : '') }, text)
    }

    function Note({ text, tone }) {
      if (!text) return null
      const cls = 'mgc-note' + (tone ? ' mgc-note-' + tone : '')
      return h('div', { className: cls }, text)
    }

    function Empty({ text }) {
      return h('div', { className: 'mgc-empty' }, text)
    }

    function Pre({ text }) {
      return h('pre', { className: 'mgc-pre' }, String(text == null ? '' : text))
    }

    function Field({ label, hint, children }) {
      return h('label', { className: 'mgc-field' }, h('span', { className: 'mgc-label' }, label), children, hint ? h('span', { className: 'mgc-note' }, hint) : null)
    }

    function Switch({ checked, onChange, label }) {
      return h(
        'button',
        { type: 'button', role: 'switch', 'aria-checked': checked ? 'true' : 'false', className: 'mgc-switch', onClick: () => onChange(!checked) },
        h('span', { className: 'mgc-switch-track' }, h('span', { className: 'mgc-switch-knob' })),
        h('span', null, label),
      )
    }

    function Stat({ label, value }) {
      return h('div', { className: 'mgc-stat' }, h('div', { className: 'mgc-stat-k' }, label), h('div', { className: 'mgc-stat-v' }, value))
    }

    function Bar({ value }) {
      const pct = typeof value === 'number' ? Math.max(0, Math.min(100, value)) : 0
      return h('div', { className: 'mgc-bar' }, h('i', { style: { width: pct + '%' } }))
    }

    function Notice({ notice }) {
      return h('div', { role: 'status', 'aria-live': 'polite', 'aria-atomic': true },
        notice ? h(Note, { text: notice.text, tone: notice.tone === 'ok' ? 'ok' : notice.tone === 'warn' ? 'warn' : 'err' }) : null)
    }

    /* ------------------------------------------------------ connect tab */
    function ConnectView({ state, reload, onNotice }) {
      const [baseUrl, setBaseUrl] = useState(state?.baseUrl || '')
      const [key, setKey] = useState('')
      const [webPort, setWebPort] = useState(String(state?.webPort || 3430))
      const [webKey, setWebKey] = useState('')
      const [providerName, setProviderName] = useState(state?.providerName || '')
      const [busy, setBusy] = useState(false)
      const [notice, say] = useNotice()
      const showQuota = state?.showQuota !== false

      useEffect(() => {
        setBaseUrl(state?.baseUrl || '')
      }, [state?.baseUrl])

      useEffect(() => {
        setProviderName(state?.providerName || '')
      }, [state?.providerName])

      useEffect(() => {
        setWebPort(String(state?.webPort || 3430))
      }, [state?.webPort])

      const busyRef = useRef(false)

      const commit = async () => {
        if (busyRef.current) return
        busyRef.current = true
        setBusy(true)
        try {
          /* 密钥留空表示沿用已存的那把，不覆盖。 */
          /* 网关密钥、Web 密钥都留空即沿用；端口保存前由服务端校验。 */
          const answer = await api('/connect', { baseUrl, key, webPort: Number(webPort) || undefined, webKey })
          await api('/ui', { providerName })
          setKey('')
          setWebKey('')
          const icons = answer?.icons
          say(
            '已保存并连接，模型侧 hub 已挂载。' +
              (icons && icons.ok ? `图标已自动取回 ${icons.saved} 个。` : icons && icons.error ? `图标这次没取到（${icons.error}），先用首字母占位。` : ''),
            'ok',
          )
          onNotice(null)
          await reload()
        } catch (error) {
          say(error.message, 'err')
        } finally {
          busyRef.current = false
          setBusy(false)
        }
      }

      const saveName = async () => {
        try {
          await api('/ui', { providerName })
          await reload()
        } catch (error) {
          say(error.message, 'err')
        }
      }

      const disconnect = async () => {
        setBusy(true)
        try {
          await api('/disconnect', {})
          say('已清除密钥，hub 已卸载。', 'ok')
          await reload()
        } catch (error) {
          say(error.message, 'err')
        } finally {
          setBusy(false)
        }
      }

      const toggleQuota = async (next) => {
        try {
          await api('/ui', { showQuota: next })
          if (typeof window !== 'undefined') window.dispatchEvent(new Event(REFRESH))
          await reload()
        } catch (error) {
          say(error.message, 'err')
        }
      }

      const health = state?.health
      const hub = state?.hub
      /* 页面地址不再手填：协议和主机取网关地址，端口就是管理端口。 */
      const pageBase = (() => {
        try {
          const raw = /^https?:\/\//i.test(baseUrl.trim()) ? baseUrl.trim() : `http://${baseUrl.trim()}`
          const origin = new URL(raw)
          return `${origin.protocol}//${origin.hostname}`
        } catch {
          return ''
        }
      })()
      const stats = health && health.ok !== false
        ? [
            Stat({ label: 'magpie 版本', value: health.version || '—' }),
            Stat({ label: '网关', value: health.gateway || '—' }),
            Stat({ label: '密钥', value: health.keyName || '—' }),
            Stat({ label: '密钥范围', value: health.full ? '完整' : health.limited ? '受限' : '—' }),
            Stat({ label: '模型', value: String(health.models ?? '—') }),
            Stat({ label: '资源库 MCP', value: String(health.servers ?? '—') }),
          ]
        : null

      return h(
        'div',
        { className: 'mgc-wrap' },
        h(
          Card,
          { title: '远端网关' },
          h(Field, { label: '网关地址', hint: '例如 http://magpie.local:3425' }, h('input', { className: 'mgc-input', value: baseUrl, placeholder: 'http://主机:3425', onChange: (event) => setBaseUrl(event.target.value), onBlur: () => { if ((baseUrl || '') !== (state?.baseUrl || '') && baseUrl.trim()) commit() } })),
          h(Field, { label: '网关密钥', hint: state?.configured ? '已保存 ' + (state.keyPreview || '') + '，留空则沿用' : '只存在本机，不上传别处' }, h('input', { className: 'mgc-input', type: 'password', value: key, placeholder: 'sk-...', onChange: (event) => setKey(event.target.value), onBlur: () => { if (key.trim()) commit() } })),
          h(
            Field,
            { label: '网关管理端口', hint: 'magpie Web 页面的端口，默认 3430；页面地址会自动拼成下面的样子' },
            h('input', { className: 'mgc-input', type: 'number', min: 1, max: 65535, value: webPort, onChange: (event) => setWebPort(event.target.value) }),
          ),
          h(
            Field,
            { label: 'Web 密钥', hint: state?.hasWebKey ? '已保存 ' + (state.webKeyPreview || '') + '，留空则沿用' : '启动日志里 k= 后面那串，或 docker 的 MAGPIE_WEB_KEY；只用来取图标、推技能' },
            h('input', { className: 'mgc-input', type: 'password', value: webKey, placeholder: state?.hasWebKey ? '••••••••' : 'k=...', onChange: (event) => setWebKey(event.target.value) }),
          ),
          h(Note, { text: pageBase ? `Web 页面地址：${pageBase}:${webPort || 3430}（自动拼的，不用填）` : '填好网关地址后，这里会自动拼出 Web 页面地址' }),
          h(Field, { label: '供应商名称', hint: '注入模型和侧边栏卡片都用这个名字，例如 我的网关' }, h('input', { className: 'mgc-input', value: providerName, placeholder: '我的网关', onChange: (event) => setProviderName(event.target.value), onBlur: () => { if ((providerName || '') !== (state?.providerName || '')) saveName() } })),
          h('div', { className: 'mgc-row' }, h(Btn, { variant: 'primary', disabled: busy, onClick: commit }, busy ? '连接中…' : '保存并连接'), h(Btn, { disabled: busy || !state?.configured, onClick: disconnect }, '清除密钥')),
          h(Notice, { notice }),
          h(Note, { text: 'Hub 身份固定为 dsh —— magpie 自带的 DeepSeek Harness 适配器，按需加载工具，不用配。' }),
        ),
        h(
          Card,
          { title: '状态' },
          stats ? h('div', { className: 'mgc-grid' }, stats) : h(Note, { text: health?.error || '还没连接。', tone: health?.error ? 'err' : undefined }),
          h('div', { className: 'mgc-split' }, h('span', { className: 'mgc-note' }, '侧边栏额度条'), h(Switch, { checked: showQuota, onChange: toggleQuota, label: showQuota ? '已显示' : '已隐藏' })),
        ),
        h(
          Card,
          { title: '模型侧挂载' },
          h(
            'div',
            { className: 'mgc-badges' },
            h(Badge, { text: hub?.status?.state === 'connected' ? '已挂载' : '未挂载', tone: hub?.status?.state === 'connected' ? 'ok' : 'warn' }),
            h(Badge, { text: '工具 ' + (hub?.status?.toolCount ?? 0) }),
            h(Badge, { text: 'mcp__magpie__find_tools' }),
            h(Badge, { text: 'mcp__magpie__call_tool' }),
          ),
          h(Note, { text: '模型先用 find_tools 找工具，再用 call_tool 调用；Artifact 发布是常驻工具。' }),
        ),
      )
    }

    /* ------------------------------------------------------- quota tab */
    /** 侧边栏太窄：1000 以下原样写，1000 以上用 k，100 万以上用 M。 */
    function compact(value) {
      const abs = Math.abs(value)
      if (abs >= 1e6) return (value / 1e6).toFixed(1).replace(/\.0$/, '') + 'M'
      if (abs >= 1e3) {
        const k = value / 1e3
        return (k >= 100 ? Math.round(k) : Math.round(k * 10) / 10) + 'k'
      }
      return String(Math.round(value * 100) / 100)
    }

    /** 「5 hours」→「5h」、「7 days」→「7d」，其余原样。 */
    function shortWindow(name) {
      const raw = String(name || '').trim()
      const hours = /^(\d+)\s*hour/i.exec(raw)
      if (hours) return hours[1] + 'h'
      const days = /^(\d+)\s*day/i.exec(raw)
      if (days) return days[1] + 'd'
      const weeks = /^(\d+)\s*week/i.exec(raw)
      if (weeks) return weeks[1] + 'w'
      const minutes = /^(\d+)\s*min/i.exec(raw)
      if (minutes) return minutes[1] + 'min'
      return raw
    }

    /** 上游单位不统一（credits / credit / 积分 / 元…）：credits 一律写「积分」，其余保留。 */
    function unitOf(item) {
      const unit = String(item?.unit || '').trim()
      if (/^credits?$/i.test(unit)) return '积分'
      return unit
    }

    /** 数字和单位之间不留空格：「588.7 积分」→「588.7积分」。 */
    function withUnit(line, unit) {
      return unit ? line + unit : line
    }

    function shortAmount(item, mode) {
      const amount = mode === 'used' ? item?.usedAmount : item?.remainingAmount
      if (typeof amount !== 'number') return ''
      const limit = typeof item?.limit === 'number' ? item.limit : null
      const unit = unitOf(item)
      const left = compact(Math.round(amount * 100) / 100)
      if (!limit) return withUnit(left, unit)
      return mode === 'used' ? withUnit(left, unit) : withUnit(left + ' / ' + compact(limit), unit)
    }

    /** 有总量就显示合计数量（剩余/总额），纯百分比的窗口显示百分比。 */
    function amountOf(item, mode) {
      /* 钱包型（每天 200 次这种）没有百分比，只有一笔余额；「已用」对它没有意义。 */
      if (item?.balanceOnly === true) return mode === 'used' ? '—' : String(item?.display || '').trim() || '—'
      const value = mode === 'used' ? item?.used : item?.remaining
      if (typeof value !== 'number') return ''
      const unit = unitOf(item)
      const amount = mode === 'used' ? item?.usedAmount : item?.remainingAmount
      const limit = typeof item?.limit === 'number' ? item.limit : null
      const cleaned = (line) => String(line).replace(/\s*credits?\s*/gi, ' ')
      if (mode === 'remaining' && item?.display && (item?.accounts ?? 0) <= 1) return withUnit(cleaned(item.display).trim(), unit)
      if (typeof amount === 'number' && limit) {
        const rounded = Math.round(amount * 100) / 100
        return withUnit(mode === 'used' ? rounded.toLocaleString('zh-CN') : rounded.toLocaleString('zh-CN') + ' / ' + limit.toLocaleString('zh-CN'), unit)
      }
      if (mode === 'remaining' && typeof amount === 'number') return withUnit((Math.round(amount * 100) / 100).toLocaleString('zh-CN'), unit)
      if (item?.display) return withUnit(cleaned(item.display).trim(), unit)
      return value + '%'
    }

    function ProviderRows({ providers, mode, withWindows, stamp = 0 }) {
      if (!providers.length) return h(Empty, { text: '网关没有返回额度数据。' })
      return h(
        'div',
        { className: 'mgc-list' },
        providers.map((provider) => {
          const value = mode === 'used' ? provider.used : provider.remaining
          const pct = typeof value === 'number' ? value : null
          const wallet = provider.balanceOnly === true
          return h(
            'div',
            { className: 'mgc-item', key: provider.id },
            h(
              'div',
              { className: 'mgc-item-main' },
              h(
                'div',
                { className: 'mgc-split' },
                h(
                  'span',
                  { className: 'mgc-quota-head' },
                  h(ProviderIcon, {
            key: (provider.icon || provider.id) + ':' + stamp,
            icon: provider.icon,
            name: provider.name || provider.id,
            stamp: stamp,
          }),
                  h('span', { className: 'mgc-item-name' }, provider.name || provider.id),
                ),
                h('span', { className: 'mgc-quota-v ' + (wallet ? '' : toneOf(pct)) }, wallet ? (amountOf(provider, mode) || '—') : pct === null ? '—' : pct + '%'),
              ),
              wallet
                ? h('div', { className: 'mgc-bal-cap' }, '钱包型余额 · 按面额结算，没有百分比')
                : h('div', { className: toneOf(pct) }, h(Bar, { value: pct === null ? 0 : pct })),
              h(
                'div',
                { className: 'mgc-item-id' },
                [wallet ? '' : amountOf(provider, mode), provider.accounts + ' 个账号合计', wallet ? '' : provider.limiting ? '主窗口：' + provider.limiting : '没有可用窗口', provider.resetsAt ? '重置 ' + fmtReset(provider.resetsAt) : '', provider.plans && provider.plans.length ? provider.plans.join(' / ') : '']
                  .filter(Boolean)
                  .join(' · '),
              ),
              withWindows && provider.windows && provider.windows.length > 1
                ? h(
                    'div',
                    { className: 'mgc-badges' },
                    provider.windows.map((window) =>
                      h(Badge, {
                        key: window.name,
                        text: [window.name, window.accounts > 1 ? window.accounts + ' 账号' : '', amountOf(window, mode), window.remaining + '%' + (window.averaged ? '（平均）' : ''), window.aside ? '补充' : ''].filter(Boolean).join(' · '),
                      }),
                    ),
                  )
                : null,
            ),
          )
        }),
      )
    }

    function QuotaView({ onNotice, quotaMode, quotaRefresh }) {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const [mode, setMode] = useState(quotaMode === 'used' ? 'used' : 'remaining')
      const [refresh, setRefresh] = useState(() => ({ mode: 'interval', minutes: 30, time: '09:00', ...(quotaRefresh || {}) }))
      const load = useCallback(async (fresh) => {
        setBusy(true)
        try {
          const payload = await api('/quota', fresh ? { fresh: true } : {})
          setData(payload)
          if (payload.quotaMode) setMode(payload.quotaMode)
          if (payload.refresh) setRefresh((current) => ({ ...current, ...payload.refresh }))
          setError('')
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }, [])
      useEffect(() => {
        load(false)
      }, [load])

      const pick = async (next) => {
        setMode(next)
        try {
          await api('/ui', { quotaMode: next })
          if (typeof window !== 'undefined') window.dispatchEvent(new Event(REFRESH))
        } catch (err) {
          onNotice(err.message, 'err')
        }
      }

      const saveRefresh = async (patch) => {
        const next = { ...refresh, ...patch }
        setRefresh(next)
        try {
          const answer = await api('/ui', { quotaRefresh: next })
          if (answer.quotaRefresh) setRefresh(answer.quotaRefresh)
        } catch (err) {
          onNotice(err.message, 'err')
        }
      }

      const label = mode === 'used' ? '已用' : '剩余'
      return h(
        'div',
        { className: 'mgc-wrap' },
        h(
          Card,
          {
            title: '供应商额度',
            actions: h(
              React.Fragment,
              null,
              h(
                'div',
                { className: 'mgc-seg' },
                h('button', { type: 'button', className: 'mgc-seg-btn', 'aria-selected': mode === 'remaining' ? 'true' : 'false', onClick: () => pick('remaining') }, '剩余'),
                h('button', { type: 'button', className: 'mgc-seg-btn', 'aria-selected': mode === 'used' ? 'true' : 'false', onClick: () => pick('used') }, '已用'),
              ),
              h(Btn, { size: 'sm', disabled: busy, onClick: () => load(true) }, busy ? '刷新中…' : '刷新'),
            ),
          },
          h(Note, {
            text:
              '每个供应商都是它下面全部账号的加总：有总额度的窗口按「合计剩余 / 合计额度」算百分比，只给百分比的窗口（按小时/天的限额）没有绝对量可加，取各账号平均。' +
              '一个供应商有多个窗口时，横条和百分比看主窗口，其余窗口列在下面；「补充」是赠送/额外额度，也一并加进自己的窗口里。',
          }),
          h(Note, { text: '上次刷新：' + (data?.fetchedAt ? new Date(data.fetchedAt).toLocaleString('zh-CN') : '—') }),
          error
            ? h(Note, { text: error, tone: 'err' })
            : data
              ? h(ProviderRows, { providers: data.providers || [], mode, withWindows: true, stamp: data.fetchedAt || 0 })
              : h(Empty, { text: '读取中…' }),
          h(Note, { text: '当前按「' + label + '」显示；有总量的窗口显示积分/金额，纯百分比的窗口显示百分比。' }),
        ),
        h(
          Card,
          { title: '刷新时间' },
          h(Note, { text: '额度是缓存读的，这里决定多久去网关取一次；点上面的「刷新」会立刻取一次。' }),
          h(
            Field,
            { label: '方式' },
            h(
              'select',
              { className: 'mgc-input', value: refresh.mode, onChange: (event) => saveRefresh({ mode: event.target.value }) },
              h('option', { value: 'interval' }, '按间隔'),
              h('option', { value: 'daily' }, '每天固定时间'),
              h('option', { value: 'off' }, '不自动刷新'),
            ),
          ),
          refresh.mode === 'interval'
            ? h(Field, { label: '间隔（分钟）', hint: '1 – 1440' }, h('input', { className: 'mgc-input', type: 'number', min: 1, max: 1440, value: refresh.minutes, onChange: (event) => setRefresh({ ...refresh, minutes: Number(event.target.value) || 1 }), onBlur: () => saveRefresh({ minutes: refresh.minutes }) }))
            : null,
          refresh.mode === 'daily'
            ? h(Field, { label: '每天几点', hint: '本机时间，例如 09:00' }, h('input', { className: 'mgc-input', type: 'time', value: refresh.time, onChange: (event) => saveRefresh({ time: event.target.value }) }))
            : null,
        ),
      )
    }

    /* ------------------------------------------------------ models tab */
    function ModelsView({ onNotice, providerName }) {
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const [filter, setFilter] = useState('')
      const [pending, setPending] = useState('')
      const [modelRefresh, setModelRefresh] = useState({ enabled: false, minutes: 30 })
      const [defaultModel, setDefaultModel] = useState('')

      const name = (providerName || '').trim()

      const query = useCallback(async (wanted, fresh) => {
        setBusy(true)
        try {
          const payload = await api('/models', { provider: wanted || '', ...(fresh ? { refresh: true } : {}) })
          setData(payload)
          setModelRefresh(payload.modelRefresh || { enabled: false, minutes: 30 })
          setDefaultModel(payload.defaultModel || '')
          setError('')
        } catch (err) {
          setError(err.message)
        } finally {
          setBusy(false)
        }
      }, [])

      const saveModelOptions = async (patch) => {
        const next = { modelRefresh, defaultModel, ...patch }
        setModelRefresh(next.modelRefresh)
        setDefaultModel(next.defaultModel)
        try {
          await api('/ui', { modelRefresh: next.modelRefresh, defaultModel: next.defaultModel })
          onNotice('模型自动更新设置已保存。', 'ok')
        } catch (err) {
          onNotice('设置保存失败：' + err.message, 'err')
        }
      }

      /* 打开这个标签页就把目录读出来：首次真去网关取，之后命中宿主的 5 分钟缓存。 */
      useEffect(() => {
        query(name)
      }, [query, name])

      const inject = async (ids) => {
        if (!ids.length) return
        if (!name) {
          onNotice('先去「连接 → 远端网关」里填供应商名称，再点注入。', 'err')
          return
        }
        setPending(ids[0])
        try {
          const payload = await api('/models/inject', { provider: name, ids })
          const bits = ['已把 ' + payload.added.length + ' 个模型注入供应商「' + payload.provider + '」']
          if (payload.missing.length) bits.push('网关里没有：' + payload.missing.join('、'))
          bits.push('聊天模型选择器里就能选到它们。')
          onNotice(bits.join('；'), 'ok')
          await query(name)
        } catch (err) {
          onNotice(err.message, 'err')
        } finally {
          setPending('')
        }
      }

      const remove = async (id) => {
        setPending(id)
        try {
          const payload = await api('/models/remove', { provider: name, ids: [id] })
          onNotice('已从「' + payload.provider + '」移除 ' + payload.removed.length + ' 个模型。', 'ok')
          await query(name)
        } catch (err) {
          onNotice(err.message, 'err')
        } finally {
          setPending('')
        }
      }

      const confirmed = (text) => typeof window === 'undefined' || typeof window.confirm !== 'function' || window.confirm(text)

      /* 一键移除：把该供应商里已注入的模型条目全部拿掉。 */
      const removeAll = async (ids) => {
        if (!name) return onNotice('先去「连接 → 远端网关」里填供应商名称。', 'err')
        if (!ids.length) return onNotice('当前没有已注入的模型可移除。', 'err')
        if (!confirmed(`从供应商「${name}」移除已注入的 ${ids.length} 个模型？`)) return
        setBusy(true)
        try {
          const payload = await api('/models/remove', { provider: name, ids, dropProvider: true })
          const miss = ids.filter((id) => !payload.removed.includes(id))
          const bits = ['移除 ' + payload.removed.length + ' 个']
          if (payload.dropped) bits.push('供应商条目已清空并删除')
          if (miss.length) bits.push('实际未找到 ' + miss.length + ' 个：' + miss.join('、'))
          onNotice(bits.join('；') + '。', miss.length ? 'err' : 'ok')
          await query(name)
        } catch (err) {
          onNotice('移除失败：' + err.message, 'err')
        } finally {
          setBusy(false)
        }
      }

      /* 一键更新：一次请求把该供应商的模型列表整份重建成网关当前目录（服务端一个原子写入），
       * 所以不存在「先删后加、中途失败留下空供应商」的半成品。 */
      const updateAll = async (injectedIds, allIds) => {
        if (!name) return onNotice('先去「连接 → 远端网关」里填供应商名称。', 'err')
        if (!allIds.length) return onNotice('网关没有公布任何模型，没法全量更新。', 'err')
        if (!confirmed(`先移除已注入的 ${injectedIds.length} 个，再全量注入 ${allIds.length} 个？`)) return
        setBusy(true)
        try {
          const payload = await api('/models/inject', { provider: name, ids: allIds, replace: true })
          const bits = ['移除 ' + payload.removed.length + ' 个', '注入 ' + payload.added.length + ' 个']
          if (payload.missing?.length) bits.push('注入失败 ' + payload.missing.length + ' 个：' + payload.missing.join('、'))
          onNotice(bits.join('；') + '。', payload.missing?.length ? 'err' : 'ok')
        } catch (err) {
          onNotice('更新失败：' + err.message + '（配置未改动）', 'err')
        } finally {
          await query(name)
          setBusy(false)
        }
      }

      const models = (data?.models || []).filter((model) => {
        const needle = filter.trim().toLowerCase()
        if (!needle) return true
        return [model.id, model.displayName, model.owner, model.route].join(' ').toLowerCase().includes(needle)
      })
      const notInjected = models.filter((model) => !model.injected).map((model) => model.id)
      /* 批量操作针对整份目录，不受筛选框影响。 */
      const injectedAll = data?.target?.ids || (data?.models || []).filter((model) => model.injected).map((model) => model.id)
      const catalogAll = (data?.models || []).map((model) => model.id)

      return h(
        'div',
        { className: 'mgc-wrap' },
        data
          ? h(
              Card,
              { title: '路由 → 模型' },
              (data.groups || []).length
                ? h(
                    'div',
                    { className: 'mgc-list' },
                    data.groups.map((group) =>
                      h(
                        'div',
                        { className: 'mgc-item', key: group.kind },
                        h('div', { className: 'mgc-item-main' }, h('div', { className: 'mgc-item-name' }, group.label), h('div', { className: 'mgc-badges' }, group.models.map((model) => h(Badge, { key: model.id, text: model.id + (model.owner ? ' · ' + model.owner : '') })))),
                      ),
                    ),
                  )
                : h(Empty, { text: '没有读到路由。' }),
            )
          : null,
        h(
          Card,
          {
            title: '自动注入',
            actions: h('div', { className: 'mgc-auto-head-actions' },
              h(Badge, { text: '供应商：' + (name || '未设置'), tone: name ? undefined : 'warn' }),
              h(Btn, { size: 'sm', variant: 'primary', disabled: busy, onClick: () => query(name, true) }, busy ? '读取中…' : '刷新目录'),
            ),
          },
          h('div', { className: 'mgc-auto-controls' },
            h(Switch, { checked: modelRefresh.enabled, label: '自动更新模型', onChange: (enabled) => saveModelOptions({ modelRefresh: { ...modelRefresh, enabled } }) }),
            h('label', { className: 'mgc-auto-field' }, h('span', { className: 'mgc-label' }, '间隔（分）'), h('input', { className: 'mgc-input', type: 'number', min: 1, max: 1440, value: modelRefresh.minutes, onChange: (event) => setModelRefresh({ ...modelRefresh, minutes: Number(event.target.value) || 1 }), onBlur: () => saveModelOptions({ modelRefresh }) })),
            h('label', { className: 'mgc-auto-field' }, h('span', { className: 'mgc-label' }, '回退'), h('select', { className: 'mgc-input', value: defaultModel, onChange: (event) => saveModelOptions({ defaultModel: event.target.value }) }, h('option', { value: '' }, '请选择模型'), (data?.models || []).map((model) => h('option', { key: model.id, value: model.id }, model.displayName && model.displayName !== model.id ? model.displayName + '（' + model.id + '）' : model.id)))),
          ),
          error ? h(Note, { text: error, tone: 'err' }) : null,
          data?.error ? h(Note, { text: '网关读取失败：' + data.error, tone: 'warn' }) : null,
          !data && busy ? h(Empty, { text: '正在读模型目录…' }) : null,
          !data && !busy ? h(Empty, { text: '还没读到模型目录。' }) : null,
          data && !busy ? h(Note, { text: '目录 ' + (data.models || []).length + ' 个 · ' + (data.fetchedAt ? new Date(data.fetchedAt).toLocaleString('zh-CN') : '—') }) : null,
          data && !busy && (data.models || []).length === 0 ? h(Empty, { text: '网关没公布任何模型。' }) : null,
        ),
        data
          ? h(
              Card,
              {
                title: '模型目录',
                actions: h(
                  React.Fragment,
                  null,
                  h(Btn, { size: 'sm', variant: 'primary', disabled: busy || !name || notInjected.length === 0, onClick: () => inject(notInjected) }, '注入全部未注入（' + notInjected.length + '）'),
                  h(Btn, { size: 'sm', variant: 'danger', disabled: busy || !name || injectedAll.length === 0, onClick: () => removeAll(injectedAll) }, '一键移除（' + injectedAll.length + '）'),
                  h(Btn, { size: 'sm', variant: 'primary', disabled: busy || !name || catalogAll.length === 0, onClick: () => updateAll(injectedAll, catalogAll) }, '一键更新（全量重注入）'),
                  h(Btn, { size: 'sm', disabled: busy, onClick: () => query(name, true) }, '刷新'),
                ),
              },
              h('input', { className: 'mgc-input', value: filter, placeholder: '筛选 id / 名称 / 上游', onChange: (event) => setFilter(event.target.value) }),
              models.length
                ? h(
                    'div',
                    { className: 'mgc-list' },
                    models.map((model) =>
                      h(
                        'div',
                        { className: 'mgc-item', key: model.id },
                        h(
                          'div',
                          { className: 'mgc-item-main' },
                          h('div', { className: 'mgc-item-name' }, model.displayName || model.id),
                          h('div', { className: 'mgc-item-id' }, model.id),
                          h(
                            'div',
                            { className: 'mgc-badges' },
                            h(Badge, { text: ROUTE_LABEL[model.route] || model.route }),
                            model.owner ? h(Badge, { text: model.owner }) : null,
                            model.context ? h(Badge, { text: '上下文 ' + fmtTokens(model.context) }) : null,
                            model.maxTokens ? h(Badge, { text: '输出 ' + fmtTokens(model.maxTokens) }) : null,
                            (model.input || []).length ? h(Badge, { text: '输入 ' + model.input.join('+') }) : null,
                            model.tools ? h(Badge, { text: '工具' }) : null,
                            model.reasoning ? h(Badge, { text: model.levels && model.levels.length ? '推理 ' + model.levels.join('/') : '推理' }) : null,
                          ),
                        ),
                        h(
                          'div',
                          { className: 'mgc-item-acts' },
                          h(Btn, { size: 'sm', onClick: () => navigator.clipboard && navigator.clipboard.writeText(model.id) }, '复制'),
                          model.injected
                            ? h(Btn, { size: 'sm', variant: 'danger', disabled: pending === model.id || !name, onClick: () => remove(model.id) }, '移除')
                            : h(Btn, { size: 'sm', variant: 'primary', disabled: pending === model.id || !name, onClick: () => inject([model.id]) }, pending === model.id ? '注入中…' : '注入'),
                        ),
                      ),
                    ),
                  )
                : h(Empty, { text: '没有匹配的模型。' }),
            )
          : null,
      )
    }

    /* --------------------------------------------------- artifacts tab */
    function ArtifactsView({ onNotice }) {
      const [rows, setRows] = useState(null)
      const [raw, setRaw] = useState('')
      const [detail, setDetail] = useState(null)
      const [busy, setBusy] = useState(false)
      const [title, setTitle] = useState('')
      const [html, setHtml] = useState('')
      const queryRef = useRef('')
      const [query, setQuery] = useState('')

      const load = useCallback(async () => {
        setBusy(true)
        try {
          const payload = await api('/artifacts', { action: 'list', limit: 25, ...(queryRef.current ? { query: queryRef.current } : {}) })
          const list = payload?.data?.artifacts ?? payload?.data ?? parseArtifacts(payload?.text ?? payload?.raw ?? '')
          if (Array.isArray(list) && list.length) {
            setRows(list.map((item) => ({ title: item.title || item.name || item.id, address: item.address || item.url || '', id: item.id, version: item.version })))
            setRaw('')
          } else {
            setRows([])
            setRaw(String(payload?.text ?? payload?.raw ?? ''))
          }
        } catch (error) {
          onNotice(error.message, 'err')
          setRows([])
        } finally {
          setBusy(false)
        }
      }, [onNotice])

      useEffect(() => {
        load()
      }, [load])

      const act = async (body, okText) => {
        setBusy(true)
        try {
          const payload = await api('/artifacts', body)
          if (okText) onNotice(okText, 'ok')
          return payload
        } catch (error) {
          onNotice(error.message, 'err')
          return null
        } finally {
          setBusy(false)
        }
      }

      const open = async (row) => {
        const payload = await act({ action: 'read', id: row.id }, null)
        if (payload) setDetail({ row, text: String(payload?.text ?? payload?.raw ?? '') })
      }

      /** 「打开」交给本机浏览器：open_artifact 只开 magpie 那台电脑的浏览器，远端调用者只拿到一句话。 */
      const openInBrowser = async (row) => {
        const payload = await act({ action: 'open', id: row.id }, null)
        const url = payload?.url || payload?.address || row.address
        if (!url) {
          onNotice('网关没给出这个 artifact 的地址。', 'err')
          return
        }
        try {
          window.open(url, '_blank', 'noopener')
        } catch {
          /* 弹窗被拦也还有地址可复制 */
        }
        onNotice('已在本机浏览器打开：' + url, 'ok')
      }

      const copyAddress = async (row) => {
        const payload = await act({ action: 'open', id: row.id }, null)
        const url = payload?.url || payload?.address || row.address
        if (!url) {
          onNotice('网关没给出这个 artifact 的地址。', 'err')
          return
        }
        try {
          await navigator.clipboard.writeText(url)
        } catch {
          /* 没有剪贴板权限就把它显示出来 */
        }
        onNotice('地址：' + url, 'ok')
      }

      const publish = async () => {
        const payload = await act({ action: 'publish', title, html }, '已发布。')
        if (payload) {
          setTitle('')
          setHtml('')
          await load()
        }
      }

      const listCard = h(
        Card,
        {
          title: '已发布',
          actions: h(
            React.Fragment,
            null,
            h('input', { className: 'mgc-input', style: { width: '150px', height: '28px', fontSize: '12px' }, value: query, placeholder: '搜索标题', onChange: (event) => { setQuery(event.target.value); queryRef.current = event.target.value } }),
            h(Btn, { size: 'sm', disabled: busy, onClick: load }, busy ? '读取中…' : '刷新'),
          ),
        },
        rows && rows.length
          ? h(
              'div',
              { className: 'mgc-list' },
              rows.map((row) =>
                h(
                  'div',
                  { className: 'mgc-item', key: row.id || row.title },
                  h('div', { className: 'mgc-item-main' }, h('div', { className: 'mgc-item-name' }, row.title), h('div', { className: 'mgc-item-id' }, [row.address, row.id, row.version ? 'v' + row.version : ''].filter(Boolean).join(' · '))),
                  h(
                    'div',
                    { className: 'mgc-item-acts' },
                    h(Btn, { size: 'sm', onClick: () => open(row) }, '读取'),
                    h(Btn, { size: 'sm', variant: 'primary', disabled: busy, onClick: () => openInBrowser(row) }, '打开'),
                    h(Btn, { size: 'sm', disabled: busy, onClick: () => copyAddress(row) }, '复制地址'),
                    h(Btn, { size: 'sm', variant: 'danger', onClick: async () => { await act({ action: 'delete', id: row.id }, '已删除。'); await load() } }, '删除'),
                  ),
                ),
              ),
            )
          : h(
              React.Fragment,
              null,
              h(Note, { text: 'Artifact 要等某个 agent 调用 publish_artifact 发布后才会出现；列表空就是远端 magpie 上确实一个都没有。远端 agent 必须把页面作为 HTML 传过来，传本机文件路径会被拒绝 —— magpie 读不到你的磁盘。' }),
              raw ? h(Pre, { text: raw }) : null,
            ),
      )

      const detailCard = detail
        ? h(Card, { title: detail.row.title, actions: h(Btn, { size: 'sm', onClick: () => setDetail(null) }, '收起') }, h(Pre, { text: detail.text || '（空）' }))
        : null

      const publishCard = h(
        Card,
        { title: '发布新页面' },
        h(Field, { label: '标题' }, h('input', { className: 'mgc-input', value: title, onChange: (event) => setTitle(event.target.value) })),
        h(Field, { label: 'HTML' }, h('textarea', { className: 'mgc-textarea', value: html, placeholder: '<!doctype html>…', onChange: (event) => setHtml(event.target.value) })),
        h('div', { className: 'mgc-row' }, h(Btn, { variant: 'primary', disabled: busy || !html.trim(), onClick: publish }, '发布')),
        h(Note, { text: '页面只显示源码预览，不会内联执行。远端发布只能把页面写成 HTML，不能给本机文件路径。' }),
      )

      return h('div', { className: 'mgc-wrap' }, listCard, detailCard, publishCard)
    }

    /* ------------------------------------------------------ skills tab */
    async function uploadLocalSkill(entry, request) {
      return request('/skills', { action: 'push', dir: entry.path, name: entry.name })
    }

    function SkillsView({ onNotice }) {
      const [data, setData] = useState(null)
      const [detail, setDetail] = useState(null)
      const [removePrompt, setRemovePrompt] = useState(null)
      const [keepBackup, setKeepBackup] = useState(true)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')

      const load = useCallback(async () => {
        setBusy(true)
        try {
          /* 资源库 tar.gz 可能被网关拒（局域网共享模式 403）；本机清单另有接口，别让它一起死。 */
          const [library, localsOnly] = await Promise.all([
            api('/skills', { action: 'list', fresh: true }).catch((err) => ({ __error: err.message })),
            api('/skills', { action: 'locals' }).catch(() => ({ local: [] })),
          ])
          setData({
            skills: library.skills || [],
            skillsDir: library.skillsDir || localsOnly.skillsDir || '',
            local: (library.local && library.local.length ? library.local : localsOnly.local) || [],
          })
          setError(library.__error ? '远端资源库暂时读不到：' + library.__error : '')
        } finally {
          setBusy(false)
        }
      }, [])

      useEffect(() => {
        load()
      }, [load])

      const act = async (body, okText) => {
        setBusy(true)
        try {
          const payload = await api('/skills', body)
          if (okText) onNotice(typeof okText === 'function' ? okText(payload) : okText, 'ok')
          await load()
          return payload
        } catch (err) {
          onNotice(err.message, 'err')
          return null
        } finally {
          setBusy(false)
        }
      }

      const remote = data?.skills || []
      const locals = data?.local || []
      const localByName = new Map(locals.map((entry) => [entry.name, entry]))
      const remoteNames = new Set(remote.map((item) => item.name))

      const download = (name) =>
        act({ action: 'install', name }, (answer) =>
          `${name}：下载了 ${answer.written} 个文件${answer.backup ? `，旧的备份到 ${answer.backup}` : ''}。`,
        )

      const upload = async (entry) => {
        setBusy(true)
        try {
          const answer = await uploadLocalSkill(entry, api)
          const operation = answer.operation === 'overwrite' ? '已覆盖上传' : answer.operation === 'create' ? '已新建上传' : '已上传'
          onNotice(`${answer.name}：${operation} SKILL.md${answer.skipped?.length ? `；${answer.skipped.length} 个附加文件未上传` : ''}。`, 'ok')
        } catch (err) {
          onNotice(err.message, 'err')
        } finally {
          await load()
          setBusy(false)
        }
      }

      const removeLocal = (name) => {
        if (busy || !localByName.get(name)?.pulled) return
        if (typeof window === 'undefined' || !window.confirm(`从本机移除「${name}」技能及其附属文件？远端资源库会保留。`)) return
        return act({ action: 'remove', name, confirm: true }, `已从本机移除「${name}」，远端资源库已保留。`)
      }

      const requestRemoteRemove = (item) => {
        if (busy || !item.uploadedByMe) return
        setKeepBackup(true)
        setRemovePrompt(item)
      }

      const confirmRemoteRemove = async () => {
        if (busy || !removePrompt?.uploadedByMe) return
        const result = await act(
          { action: 'remove-remote', name: removePrompt.name, confirm: true, keepBackup },
          `${removePrompt.name}：已从资源库删除${keepBackup ? '，并移入备份' : '，且未保留备份'}。`,
        )
        if (result) setRemovePrompt(null)
      }

      const downloadAll = async () => {
        setBusy(true)
        try {
          const payload = await api('/skills', { action: 'sync' })
          const count = (state) => payload.results.filter((item) => item.state === state).length
          onNotice(`全部下载：${count('downloaded')} 个完成，${count('skipped')} 个跳过。`, count('skipped') ? 'err' : 'ok')
          await load()
        } catch (err) {
          onNotice(err.message, 'err')
        } finally {
          setBusy(false)
        }
      }

      const remoteCard = h(
        Card,
        {
          title: '远端资源库',
          actions: h(Btn, { size: 'sm', variant: 'primary', disabled: busy || !remote.length, onClick: downloadAll }, busy ? '下载中…' : '全部下载'),
        },
        h(Note, { text: '点击「下载」把技能存到 ' + (data?.skillsDir || '$DSH_HOME/skills') + '，新会话才会加载。本机已有同名技能时不覆盖。行末垃圾桶仅移除本机副本，保留远端资源库。' }),
        error ? h(Note, { text: error, tone: 'err' }) : null,
        remote.length
          ? h(
              'div',
              { className: 'mgc-list' },
              remote.map((item) => {
                const local = localByName.get(item.name)
                const blocked = Boolean(local && !local.pulled)
                return h(
                  'div',
                  { className: 'mgc-item', key: 'r:' + item.name },
                  h(
                    'div',
                    { className: 'mgc-item-main' },
                    h('div', { className: 'mgc-item-name' }, item.name, item.uploadedByMe ? h(Badge, { text: '本机上传', tone: 'ok' }) : null),
                    h('div', { className: 'mgc-item-id' }, `远端 ${item.files} 个文件${local ? ` · 本机已有${local.pulled ? '（资源库）' : ''}` : ' · 无本机副本'}`),
                  ),
                  h(
                    'div',
                    { className: 'mgc-item-acts' },
                    h(Btn, { size: 'sm', onClick: async () => { const payload = await api('/skills', { action: 'read', name: item.name }).catch((err) => { onNotice(err.message, 'err'); return null }); if (payload) setDetail({ name: item.name, text: payload.text }) } }, '预览'),
                    h(
                      Btn,
                      {
                        size: 'sm',
                        variant: 'primary',
                        disabled: busy || blocked,
                        title: blocked ? '本机已有同名技能' : '',
                        onClick: () => download(item.name),
                      },
                      blocked ? '本机已有同名技能' : local?.pulled ? '重新下载' : '下载',
                    ),
                    h('button', {
                      type: 'button',
                      className: 'mgc-icon-btn',
                      disabled: busy || !local?.pulled,
                      title: local?.pulled ? '移除本机副本，保留远端资源库' : '无可移除的本机副本',
                      'aria-label': local?.pulled ? `移除「${item.name}」的本机副本` : `「${item.name}」无可移除的本机副本`,
                      onClick: () => removeLocal(item.name),
                    }, h(IconTrash)),
                    item.uploadedByMe ? h(Btn, {
                      size: 'sm',
                      variant: 'danger',
                      disabled: busy,
                      onClick: () => requestRemoteRemove(item),
                    }, '从资源库删除') : null,
                  ),
                )
              }),
            )
          : h(Empty, { text: '远端资源库还没有技能。' }),
      )

      const localCard = h(
        Card,
        {
          title: '本机技能',
          actions: h(Btn, { size: 'sm', disabled: busy, onClick: load }, busy ? '读取中…' : '刷新'),
        },
        h(Note, { text: `本机共 ${locals.length} 个技能。「资源库存在」表示远端有同名条目。上传时同名自动覆盖，无同名则新建；结果以服务端返回为准。` }),
        locals.length
          ? h(
              'div',
              { className: 'mgc-list' },
              locals.map((entry) => {
                const uploaded = remoteNames.has(entry.name)
                return h(
                  'div',
                  { className: 'mgc-item', key: 'l:' + entry.dir },
                  h(
                    'div',
                    { className: 'mgc-item-main' },
                    h('div', { className: 'mgc-item-name' }, entry.name, entry.pulled ? h(Badge, { text: '资源库' }) : null, uploaded ? h(Badge, { text: '资源库存在', tone: 'ok' }) : null),
                    h('div', { className: 'mgc-item-id' }, [`${entry.files} 个文件`, entry.dir !== entry.name ? entry.dir : '', entry.description].filter(Boolean).join(' · ')),
                  ),
                  h(
                    'div',
                    { className: 'mgc-item-acts mgc-skill-acts' },
                    h(Btn, { size: 'sm', variant: 'primary', disabled: busy || !!error, onClick: () => upload(entry) }, busy ? '上传中…' : uploaded ? '覆盖上传' : '上传'),
                  ),
                )
              }),
            )
          : h(Empty, { text: '本机还没有技能。' }),
      )

      return h(
        'div',
        { className: 'mgc-wrap' },
        remoteCard,
        localCard,
        removePrompt ? h(Card, {
          title: `从资源库删除「${removePrompt.name}」`,
          subtitle: '仅对本机上传记录且内容指纹仍匹配的技能开放。',
        },
        h(Note, { text: '删除前会再次核对远端 SKILL.md。默认移入 Magpie 备份；取消勾选后将永久删除且不留备份。' }),
        h('label', { className: 'mgc-row' },
          h('input', { type: 'checkbox', checked: keepBackup, onChange: (event) => setKeepBackup(event.target.checked) }),
          '保留备份',
        ),
        h('div', { className: 'mgc-row' },
          h(Btn, { size: 'sm', onClick: () => setRemovePrompt(null), disabled: busy }, '取消'),
          h(Btn, { size: 'sm', variant: 'danger', onClick: confirmRemoteRemove, disabled: busy }, busy ? '删除中…' : '确认删除'),
        )) : null,
        detail ? h(Card, { title: detail.name + ' / SKILL.md', actions: h(Btn, { size: 'sm', onClick: () => setDetail(null) }, '收起') }, h(Pre, { text: detail.text })) : null,
      )
    }

    /* ------------------------------------------------------ memory tab */
    const MEMORY_KINDS = ['profile', 'preference', 'rule', 'fact', 'procedure', 'reference', 'episode']

    function MemoryView({ onNotice, digestEnabled }) {
      const [rows, setRows] = useState([])
      const [query, setQuery] = useState('')
      const [kind, setKind] = useState('')
      const [scope, setScope] = useState('all')
      const [draft, setDraft] = useState('')
      const [draftKind, setDraftKind] = useState('preference')
      const [context, setContext] = useState('')
      const [digest, setDigest] = useState('')
      const [enabled, setEnabled] = useState(digestEnabled !== false)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')

      const search = useCallback(async () => {
        setBusy(true)
        try {
          const body = { action: 'search', scope, limit: 20 }
          if (query.trim()) body.query = query.trim()
          if (kind) body.kind = kind
          const payload = await api('/memory', body)
          setRows(payload.rows || [])
          setError('')
        } catch (err) {
          setError(err.message)
          setRows([])
        } finally {
          setBusy(false)
        }
      }, [query, kind, scope])

      const loadDigest = useCallback(async () => {
        try {
          const payload = await api('/memory', { action: 'digest' })
          setDigest(payload.text || '')
          if (payload.error) setError(payload.error)
        } catch (err) {
          setError(err.message)
        }
      }, [])

      useEffect(() => {
        search()
        loadDigest()
        api('/memory', { action: 'context' })
          .then((payload) => setContext(payload.text || ''))
          .catch(() => setContext(''))
      }, [])

      const save = async () => {
        const note = draft.trim()
        if (!note) return
        setBusy(true)
        try {
          await api('/memory', { action: 'save', text: note, kind: draftKind })
          setDraft('')
          onNotice('已记下。', 'ok')
          await search()
          await loadDigest()
        } catch (err) {
          onNotice(err.message, 'err')
        } finally {
          setBusy(false)
        }
      }

      const forget = async (id) => {
        if (!id) return
        setBusy(true)
        try {
          await api('/memory', { action: 'forget', id })
          onNotice('已归档。', 'ok')
          await search()
          await loadDigest()
        } catch (err) {
          onNotice(err.message, 'err')
        } finally {
          setBusy(false)
        }
      }

      const toggleDigest = async (next) => {
        setEnabled(next)
        try {
          await api('/ui', { memoryDigest: next })
          onNotice(next ? '记忆摘要已接进提示词。' : '记忆摘要已从提示词里拿掉。', 'ok')
          if (next) await loadDigest()
        } catch (err) {
          onNotice(err.message, 'err')
        }
      }

      return h(
        'div',
        { className: 'mgc-wrap' },
        h(
          Card,
          { title: '记忆', actions: h(Btn, { size: 'sm', disabled: busy, onClick: () => { search(); loadDigest() } }, busy ? '读取中…' : '刷新') },
          h(Note, { text: '读写 magpie 自己的记忆服务（memory_search / memory_save / memory_forget），本机不另存一份。' }),
          error ? h(Note, { text: error, tone: 'err' }) : null,
          h(
            'div',
            { className: 'mgc-row' },
            h('input', { className: 'mgc-input', style: { flex: '1 1 220px' }, value: query, placeholder: '搜记忆…（留空列最近的）', onChange: (event) => setQuery(event.target.value), onKeyDown: (event) => { if (event.key === 'Enter') search() } }),
            h(
              'select',
              { className: 'mgc-input', style: { width: '140px' }, value: kind, onChange: (event) => setKind(event.target.value) },
              h('option', { value: '' }, '全部类型'),
              MEMORY_KINDS.map((item) => h('option', { key: item, value: item }, item)),
            ),
            h(
              'select',
              { className: 'mgc-input', style: { width: '120px' }, value: scope, onChange: (event) => setScope(event.target.value) },
              h('option', { value: 'all' }, '全部范围'),
              h('option', { value: 'project' }, '本项目'),
              h('option', { value: 'global' }, '全局'),
            ),
            h(Btn, { variant: 'primary', disabled: busy, onClick: search }, '搜索'),
          ),
          rows.length
            ? h(
                'div',
                { className: 'mgc-list' },
                rows.map((row, index) =>
                  h(
                    'div',
                    { className: 'mgc-item', key: row.id || 'row-' + index },
                    h(
                      'div',
                      { className: 'mgc-item-main' },
                      h('div', { className: 'mgc-item-name' }, row.text || row.meta || '（空）'),
                      h('div', { className: 'mgc-item-id' }, [row.kind, row.scope, row.meta].filter(Boolean).join(' · ')),
                    ),
                    h('div', { className: 'mgc-item-acts' }, row.id ? h(Btn, { size: 'sm', variant: 'danger', disabled: busy, onClick: () => forget(row.id) }, '忘记') : null),
                  ),
                ),
              )
            : h(Empty, { text: '还没有记忆，或者这次搜索没命中。' }),
        ),
        h(
          Card,
          { title: '记住一条' },
          h(Field, { label: '内容', hint: '一句话说清，越自足越好' }, h('textarea', { className: 'mgc-textarea', value: draft, placeholder: '例如：这个项目用 pnpm，不用 npm。', onChange: (event) => setDraft(event.target.value) })),
          h(
            'div',
            { className: 'mgc-row' },
            h(
              'select',
              { className: 'mgc-input', style: { width: '150px' }, value: draftKind, onChange: (event) => setDraftKind(event.target.value) },
              MEMORY_KINDS.map((item) => h('option', { key: item, value: item }, item)),
            ),
            h(Btn, { variant: 'primary', disabled: busy || !draft.trim(), onClick: save }, '记下来'),
          ),
        ),
        h(
          Card,
          { title: '提示词里的记忆摘要', actions: h(Btn, { size: 'sm', disabled: busy, onClick: loadDigest }, '刷新摘要') },
          h(Switch, { checked: enabled, onChange: toggleDigest, label: enabled ? '每轮都读（缓存 10 分钟）' : '不接进提示词' }),
          digest ? h(Pre, { text: digest }) : h(Note, { text: '摘要是空的：要么关着，要么 magpie 那边还没记下东西。' }),
          context ? h(Note, { text: '记忆服务看到的身份：' + context }) : null,
        ),
      )
    }

    /* --------------------------------------------------------- mcp tab */
    function McpView({ hub }) {
      const [servers, setServers] = useState([])
      const [tools, setTools] = useState(null)
      const [tool, setTool] = useState(null)
      const [args, setArgs] = useState('{}')
      const [result, setResult] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')

      const call = async (body) => {
        setBusy(true)
        try {
          return await api('/hub', body)
        } catch (err) {
          setError(err.message)
          return null
        } finally {
          setBusy(false)
        }
      }

      useEffect(() => {
        call({ action: 'servers' }).then((payload) => {
          if (payload) setServers(payload.servers || [])
        })
      }, [])

      const loadTools = async () => {
        const payload = await call({ action: 'tools' })
        if (payload) setTools(payload.tools || [])
      }

      const run = async () => {
        const payload = await call({ action: 'call', tool: tool.name, arguments: args })
        if (payload) setResult(String(payload.text ?? payload.raw ?? JSON.stringify(payload, null, 2)))
      }

      return h(
        'div',
        { className: 'mgc-wrap' },
        h(
          Card,
          { title: '资源库 MCP' },
          h(
            'div',
            { className: 'mgc-badges' },
            h(Badge, { text: hub?.status?.state === 'connected' ? '模型侧已挂载' : '模型侧未挂载', tone: hub?.status?.state === 'connected' ? 'ok' : 'warn' }),
            h(Badge, { text: '工具 ' + (hub?.status?.toolCount ?? 0) }),
          ),
          servers.length
            ? h(
                'div',
                { className: 'mgc-list' },
                servers.map((server) => h('div', { className: 'mgc-item', key: server.name }, h('div', { className: 'mgc-item-main' }, h('div', { className: 'mgc-item-name' }, server.title), h('div', { className: 'mgc-item-id' }, server.path)))),
              )
            : h(Empty, { text: busy ? '读取中…' : '没有 MCP 服务器。' }),
          h('div', { className: 'mgc-row' }, h(Btn, { size: 'sm', disabled: busy, onClick: loadTools }, busy ? '读取中…' : '读取 hub 工具')),
          error ? h(Note, { text: error, tone: 'err' }) : null,
        ),
        tools
          ? h(
              Card,
              { title: '按需工具（' + tools.length + '）' },
              tools.length
                ? h(
                    'div',
                    { className: 'mgc-list' },
                    tools.map((item) =>
                      h(
                        'div',
                        { className: 'mgc-item', key: item.name },
                        h('div', { className: 'mgc-item-main' }, h('div', { className: 'mgc-item-name' }, item.name), h('div', { className: 'mgc-item-id' }, item.description || '')),
                        h('div', { className: 'mgc-item-acts' }, h(Btn, { size: 'sm', onClick: () => { setTool(item); setArgs(JSON.stringify(item.schema?.properties ? Object.fromEntries(Object.keys(item.schema.properties).map((key) => [key, ''])) : {}, null, 2)); setResult('') } }, '调用')),
                      ),
                    ),
                  )
                : h(Empty, { text: '没有工具。' }),
            )
          : null,
        tool
          ? h(
              Card,
              { title: '调用 ' + tool.name },
              h(Field, { label: '参数（JSON）' }, h('textarea', { className: 'mgc-textarea', value: args, onChange: (event) => setArgs(event.target.value) })),
              h('div', { className: 'mgc-row' }, h(Btn, { variant: 'primary', disabled: busy, onClick: run }, busy ? '调用中…' : '调用')),
              result ? h(Pre, { text: result }) : null,
            )
          : null,
      )
    }

    /* --------------------------------------------------- settings page */
    const TABS = [
      { id: 'connect', label: '连接' },
      { id: 'quota', label: '额度' },
      { id: 'models', label: '模型' },
      { id: 'artifacts', label: 'Artifact' },
      { id: 'skills', label: '技能' },
      { id: 'memory', label: '记忆' },
      { id: 'mcp', label: 'MCP' },
    ]

    /**
     * 单个标签页渲染出错时只坏那一页，不要把整块设置页变成白屏。
     * 换标签会重建（key=tab），所以坏页不会牵连别的页。
     */
    class ViewBoundary extends React.Component {
      constructor(props) {
        super(props)
        this.state = { error: '' }
        this.retry = () => this.setState({ error: '' })
      }
      static getDerivedStateFromError(error) {
        return { error: (error && error.message) || String(error) }
      }
      render() {
        if (!this.state.error) return this.props.children
        return h(
          Card,
          { title: '这个页面出错了' },
          h(Note, { tone: 'err', text: this.state.error }),
          h(Btn, { variant: 'primary', onClick: this.retry }, '重试'),
        )
      }
    }

    function SettingsPage() {
      const [tab, setTab] = useState('connect')
      const [state, setState] = useState(null)
      const [notice, say] = useNotice()

      const reload = useCallback(async () => {
        try {
          setState(await api('/state'))
        } catch (error) {
          say(error.message, 'err')
        }
      }, [say])

      useEffect(() => {
        reload()
      }, [reload])

      const body =
        tab === 'connect'
          ? h(ConnectView, { state, reload, onNotice: say })
          : tab === 'quota'
            ? h(QuotaView, { onNotice: say, quotaMode: state?.quotaMode || 'remaining', quotaRefresh: state?.quotaRefresh })
            : tab === 'models'
              ? h(ModelsView, { onNotice: say, providerName: state?.providerName || '' })
              : tab === 'artifacts'
                ? h(ArtifactsView, { onNotice: say })
                : tab === 'skills'
                  ? h(SkillsView, { onNotice: say })
                  : tab === 'memory'
                    ? h(MemoryView, { onNotice: say, digestEnabled: state?.memoryDigest })
                    : h(McpView, { hub: state?.hub ?? null })

      return h(
        'div',
        { className: 'mgc' },
        h(
          'div',
          { className: 'mgc-wrap' },
          h(
            'div',
            { className: 'mgc-head' },
            h('div', { className: 'mgc-logo', role: 'img', 'aria-label': 'magpie 与 DeepSeek Harness' }),
            h('div', null, h('div', { className: 'mgc-title' }, 'Magpie连接器'), h('div', { className: 'mgc-sub' }, '远端 Docker 网关 · 额度 / 模型 / Artifact / 技能 / 记忆 / MCP')),
          ),
          h('div', { className: 'mgc-tabs', role: 'tablist' }, TABS.map((item) => h('button', { key: item.id, type: 'button', role: 'tab', className: 'mgc-tab', 'aria-selected': tab === item.id ? 'true' : 'false', onClick: () => setTab(item.id) }, item.label))),
          h(Notice, { notice }),
          h(ViewBoundary, { key: tab }, body),
        ),
      )
    }

    /* ------------------------------------------- sidebar quota strip */
    /** 线性图标，与宿主一致：16 网格、1.3 描边、currentColor。 */
    const svg = (children) =>
      h('svg', { viewBox: '0 0 16 16', width: 14, height: 14, fill: 'none', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' }, children)
    const IconRefresh = () => svg(h('path', { d: 'M13.5 8a5.5 5.5 0 1 1-1.6-3.9' }), h('path', { d: 'M13.6 2.2v3.2h-3.2' }))
    const IconSpinner = () => svg(h('circle', { cx: 8, cy: 8, r: 5.5, strokeOpacity: 0.3 }), h('path', { d: 'M8 2.5A5.5 5.5 0 0 1 13.5 8' }))
    const IconChevron = ({ down }) => svg(h('path', { d: down ? 'M4 6.2 8 10l4-3.8' : 'M6.2 4 10 8l-3.8 4' }))
    const IconCheck = () => svg(h('path', { d: 'M3.5 8.4 6.6 11.5 12.5 5' }))
    const IconAlert = () => svg(h('circle', { cx: 8, cy: 8, r: 5.8 }), h('path', { d: 'M8 5v3.4' }), h('path', { d: 'M8 11.1h.01' }))
    const IconTrash = () => svg([h('path', { key: 'lid', d: 'M2.5 4.5h11M6 4.5v-2h4v2' }), h('path', { key: 'bin', d: 'M4 4.5l.5 9h7l.5-9M6.5 7v4M9.5 7v4' })])

    function QuotaStrip() {
      const [state, setState] = useState(null)
      const [data, setData] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const [flash, setFlash] = useState(null)
      const flashTimer = useRef(0)
      const [collapsed, setCollapsed] = useState(() => {
        try {
          return localStorage.getItem(COLLAPSE_KEY) === '1'
        } catch {
          return false
        }
      })

      /* 图标可以在设置里随时取回：epoch 一变就换 URL、重挂 img。 */
      const [iconEpoch, setIconEpoch] = useState(0)

      const load = useCallback(async () => {
        try {
          const next = await api('/state')
          setState(next)
          if (!next.configured || next.showQuota === false) {
            setData(null)
            return
          }
          setData(await api('/quota'))
          setError('')
        } catch (err) {
          setError(err.message)
        }
      }, [])

      useEffect(() => {
        load()
        /* 只在页面可见、窗口有焦点时轮询；后台标签页一次也不发。 */
        const visible = () => typeof document === 'undefined' || document.visibilityState !== 'hidden'
        const tick = () => {
          if (visible() && (typeof document === 'undefined' || document.hasFocus === undefined || document.hasFocus())) load()
        }
        const timer = setInterval(tick, 60000)
        const onRefresh = () => {
          setIconEpoch((value) => value + 1)
          load()
        }
        const onVisible = () => {
          if (visible()) tick()
        }
        if (typeof window !== 'undefined') {
          window.addEventListener(REFRESH, onRefresh)
          window.addEventListener('focus', onVisible)
        }
        if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', onVisible)
        return () => {
          clearInterval(timer)
          if (typeof window !== 'undefined') {
            window.removeEventListener(REFRESH, onRefresh)
            window.removeEventListener('focus', onVisible)
          }
          if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('visibilitychange', onVisible)
        }
      }, [load])

      const toggle = () => {
        setCollapsed((value) => {
          const next = !value
          try {
            localStorage.setItem(COLLAPSE_KEY, next ? '1' : '0')
          } catch {}
          return next
        })
      }

      /** 进出都跟宿主 toast 一样：淡入、留一会儿、淡出再摘掉。 */
      const say = useCallback((tone, message) => {
        clearTimeout(flashTimer.current)
        setFlash({ tone, text: message, leaving: false })
        flashTimer.current = setTimeout(() => {
          setFlash((current) => (current ? { ...current, leaving: true } : current))
          flashTimer.current = setTimeout(() => setFlash(null), 160)
        }, 1500)
      }, [])

      useEffect(() => () => clearTimeout(flashTimer.current), [])

      /* 底边拖拽：直接改 DOM 高度、每帧一次，不走 React 重渲染，所以跟手。 */
      const bodyRef = useRef(null)
      const drag = useRef({ active: false, startY: 0, startH: 0, frame: 0, next: 0 })
      const [dragging, setDragging] = useState(false)
      const clampSize = (value) => Math.max(96, Math.min(560, Math.round(value)))
      useEffect(() => {
        try {
          const saved = Number(localStorage.getItem(SIZE_KEY))
          if (bodyRef.current && Number.isFinite(saved) && saved >= 96) bodyRef.current.style.maxHeight = clampSize(saved) + 'px'
        } catch {}
      }, [])
      const gripProps = {
        className: 'mgc-quota-grip' + (dragging ? ' active' : ''),
        title: '按住上下拖动，调整卡片高度',
        onPointerDown: (event) => {
          if (!bodyRef.current) return
          event.preventDefault()
          try {
            event.currentTarget.setPointerCapture(event.pointerId)
          } catch {}
          drag.current = { active: true, startY: event.clientY, startH: bodyRef.current.offsetHeight, frame: 0, next: 0 }
          setDragging(true)
        },
        onPointerMove: (event) => {
          const state = drag.current
          if (!state.active || !bodyRef.current) return
          state.next = clampSize(state.startH + (event.clientY - state.startY))
          if (state.frame) return
          state.frame = requestAnimationFrame(() => {
            state.frame = 0
            if (bodyRef.current && state.next) bodyRef.current.style.maxHeight = state.next + 'px'
          })
        },
        onPointerUp: (event) => {
          const state = drag.current
          if (!state.active) return
          state.active = false
          setDragging(false)
          try {
            event.currentTarget.releasePointerCapture(event.pointerId)
          } catch {}
          if (state.next && bodyRef.current) {
            bodyRef.current.style.maxHeight = state.next + 'px'
            try {
              localStorage.setItem(SIZE_KEY, String(state.next))
            } catch {}
          }
        },
        onPointerCancel: () => {
          drag.current.active = false
          setDragging(false)
        },
      }


      /** 手动刷新：真去网关取一次，转圈期间按钮转起来，结果落在卡片正中。 */
      const manualRefresh = async () => {
        if (busy) return
        setBusy(true)
        try {
          const next = await api('/quota', { fresh: true })
          setData(next)
          setError('')
          const at = next?.fetchedAt ? new Date(next.fetchedAt) : new Date()
          say('ok', '已刷新 ' + at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }))
        } catch (err) {
          say('err', '刷新失败：' + err.message)
        } finally {
          setBusy(false)
        }
      }

      if (!state) return null
      if (!state.configured || state.showQuota === false) return null

      const mode = state.quotaMode === 'used' ? 'used' : 'remaining'
      const providers = data?.providers || []
      const supplier = (state.providerName || '').trim()
      const caption = supplier || 'magpie 额度'
      const pick = (item) => (mode === 'used' ? item.used : item.remaining)

      const setMode = async (next) => {
        if (next === mode) return
        setState((current) => (current ? { ...current, quotaMode: next } : current))
        try {
          await api('/ui', { quotaMode: next })
        } catch (err) {
          setError(err.message)
        }
      }

      const rows = providers.map((provider) => {
        const value = pick(provider)
        const pct = typeof value === 'number' ? Math.round(Math.max(0, Math.min(100, value))) : null
        const valueTone = pct === null ? '' : pct >= 50 ? 'ok' : pct >= 15 ? 'warn' : 'err'
        const amount = provider.balanceOnly ? amountOf(provider, mode) : shortAmount(provider, mode)
        const icon = ICON_NAME.test(provider.icon || '') ? provider.icon : ''
        const bar = (width, tone) =>
          h(
            'span',
            { className: 'mgc-quota-bar' },
            h('span', { className: 'mgc-quota-bar-fill ' + (tone === 'err' ? 'is-err' : tone === 'warn' ? 'is-warn' : ''), style: { width: width + '%' } }),
          )
        /* 一个供应商只写一处额度：能算绝对量的写在图标和名称所在行，横条上不再重复百分比；
         * 只有百分比的窗口（5 小时 / 7 天这种）在各自那一行写百分比；
         * 钱包型余额也与图标、名称同一行，不另起额度行。 */
        const split = !provider.balanceOnly && (provider.windows || []).filter(
          (window) => window.limit == null && typeof window.remainingAmount !== 'number' && !window.aside && typeof window.remaining === 'number',
        ).length >= 2
        const headAmount = split ? '' : amount
        const head = h(
          'div',
          { className: 'mgc-quota-line' },
          h(ProviderIcon, { key: (icon || provider.id) + ':' + iconEpoch, icon, name: provider.name || provider.id, stamp: iconEpoch }),
          h('span', { className: 'mgc-quota-n' }, provider.name || provider.id),
          headAmount ? h('span', { className: 'mgc-quota-a' }, headAmount) : null,
        )
        const line = (label, width, tone, text, key) =>
          h(
            'div',
            { className: 'mgc-quota-win', key },
            h(
              'div',
              { className: 'mgc-quota-barline' },
              label ? h('span', { className: 'mgc-quota-wn' }, label) : null,
              bar(width, tone),
              text ? h('span', { className: 'mgc-quota-p ' + tone }, text) : null,
            ),
          )
        /* 只有百分比、没有绝对量的限额（ChatGPT 的 5h / 7d）没法相加：按窗口分开列，样式不动。 */
        const percentOnly = (provider.windows || []).filter(
          (window) => window.limit == null && typeof window.remainingAmount !== 'number' && !window.aside && typeof window.remaining === 'number',
        )
        const lines = split
          ? percentOnly.map((window) => {
              const windowValue = mode === 'used' ? window.used ?? 100 - window.remaining : window.remaining
              const windowPct = Math.round(Math.max(0, Math.min(100, windowValue ?? 0)))
              const windowTone = windowPct >= 50 ? 'ok' : windowPct >= 15 ? 'warn' : 'err'
              return line(shortWindow(window.name), windowPct, windowTone, windowPct + '%', window.name)
            })
          : [
              /* 钱包余额已在名称旁显示，无需额外的横条或占位。 */
              provider.balanceOnly
                ? null
                : line(null, pct === null ? 0 : pct, valueTone, '', 'total'),
            ]
        return h(
          'div',
          {
            className: 'mgc-quota-row',
            key: provider.id,
            title: (provider.name || provider.id) + ' · ' + provider.accounts + ' 个账号合计 · ' + amountOf(provider, mode) + (provider.balanceOnly ? '（余额型，网关没给上限）' : ''),
          },
          head,
          lines,
        )
      })


      return h(
        'div',
        { className: 'mgc mgc-quota', title: caption + ' · ' + (data?.accounts ?? 0) + ' 个账号按供应商合计' },
        h(
          'div',
          { className: 'mgc-quota-h' },
          h('span', { className: 'mgc-quota-t' }, error ? caption + ' · 读取失败' : caption),
          h('button', { type: 'button', className: 'mgc-mode-btn', onClick: () => setMode(mode === 'used' ? 'remaining' : 'used'), title: '点击切换剩余 / 已用' }, mode === 'used' ? '已用' : '剩余'),
          h('button', { type: 'button', className: 'mgc-icon-btn' + (busy ? ' is-busy' : ''), onClick: manualRefresh, title: busy ? '正在刷新' : '刷新额度', disabled: busy }, busy ? h(IconSpinner) : h(IconRefresh)),
          h('button', { type: 'button', className: 'mgc-icon-btn', onClick: toggle, title: collapsed ? '展开' : '收起' }, h(IconChevron, { down: !collapsed })),
        ),
        collapsed ? null : h('div', { className: 'mgc-quota-b', ref: bodyRef }, rows),
        collapsed ? null : h('div', gripProps),
        flash
          ? h(
              'div',
              { className: 'mgc-quota-flash' + (flash.leaving ? ' is-leaving' : ''), role: 'status', 'aria-live': 'polite' },
              h('span', { className: flash.tone, title: flash.text }, flash.tone === 'err' ? h(IconAlert) : h(IconCheck), flash.text),
            )
          : null,
      )
    }

    /** magpie 的图标名对得上就用插件自带的 SVG，对不上（file:<hash> / generic）用首字母。 */
    function ProviderIcon({ icon, name, stamp = 0 }) {
      const [broken, setBroken] = useState(false)
      if (!icon || broken) {
        const letter = (name || '?').replace(/[^\p{L}\p{N}]/gu, '').slice(0, 1).toUpperCase() || '?'
        return h('span', { className: 'mgc-quota-ico-ph', 'aria-hidden': 'true' }, letter)
      }
      return h('img', {
        className: 'mgc-quota-ico',
        src: API + '/icon?name=' + encodeURIComponent(icon) + (stamp ? '&v=' + stamp : ''),
        alt: '',
        loading: 'lazy',
        onError: () => setBroken(true),
      })
    }

    /**
     * Wrap layer over the New-session row: the strip rides above the button, so the card
     * sits at the top of the sidebar in the normal flow (no overlay). The collapsed rail
     * is 36px wide and gets the button alone.
     */
    function QuotaSlot({ wide, children }) {
      return h('div', { className: 'mgc-quota-wrap' }, wide === true ? h(QuotaStrip) : null, children)
    }

    /* ---------------------------------------------------------- apply */

    return {
      inject: ['slots'],
      apply(ctx) {
        if (globalThis[LEASE] === true) return
        globalThis[LEASE] = true
        mountStyle()

        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            {
              name: 'settings.section',
              id: 'dsh-magpie-connector',
              order: 18,
              label: () => 'Magpie连接器',
            },
            SettingsPage,
          ),
        )

        ctx.slots.inject('sidebar.session.action', () =>
          ctx.slots.register(
            {
              name: 'sidebar.session.action',
              id: 'magpie-quota-strip',
              order: 0,
            },
            QuotaSlot,
          ),
        )
      },
    }
  },
})
