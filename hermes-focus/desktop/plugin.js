// hermes-focus: FOCUS sidebar tab for Hermes Desktop (Route B).
// Hand-written ESM, no build step (same shape as artifact-hub). The engine renders the pane with plain DOM, ported
// from the approved prototype, inside one React component; popovers, menus, toasts and the drag ghost live on
// <body> so the pane can never clip them. Server half: ../dashboard/plugin_api.py.
import * as SDK from '@hermes/plugin-sdk'
import { Fragment, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { jsx } from 'react/jsx-runtime'

const { host, PANES_AREA, PALETTE_AREA, SESSION_ROW_AREAS, ROUTES_AREA, SIDEBAR_NAV_AREA, useGatewayActivationEpoch, useValue } = SDK
// Scope fencing needs the activation epoch. A Desktop SDK that does not export the hook cannot be fenced, so the pane says so
// instead of running with an epoch that never changes.
const SUPPORTED = typeof useGatewayActivationEpoch === 'function' && typeof SDK.gatewayActivationEpoch === 'function'
// The status dot is the SDK's own SessionStatusDot, never a copy of it. A Desktop that does not export it simply shows cards without a dot.
const HAS_DOT = typeof SDK.SessionStatusDot === 'function'
// The row lead cell is the host's own (14 px grid cell), so a card's title starts on the same left edge as a Sessions row's title.
const LEAD = typeof SDK.SIDEBAR_ROW_LEAD === 'string' && SDK.SIDEBAR_ROW_LEAD.trim() ? SDK.SIDEBAR_ROW_LEAD.trim() : 'grid size-3.5 shrink-0 place-items-center'

const CSS_TEXT = String.raw`
.hf-root,.hf-layer{font-size:13px;line-height:1.4;color:var(--ui-text-primary);--hf-pop-shadow:var(--ui-shadow-pop,0 10px 30px -6px rgba(0,0,0,.28),0 0 0 1px rgba(0,0,0,.04))}
.hf-root{position:relative;display:flex;flex-direction:column;height:100%;min-height:0;min-width:0;container-type:inline-size}
.hf-root *,.hf-layer *{box-sizing:border-box}
.hf-root button,.hf-layer button,.hf-layer input,.hf-root input{font-family:inherit;color:inherit}
.hf-head{flex:none;display:flex;align-items:center;gap:6px;height:32px;padding:0 6px 0 10px}
.hf-head .hf-h{font-size:.6875rem;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--ui-text-tertiary)}
.hf-head .hf-n{font-size:.6875rem;font-weight:500;color:var(--ui-text-quaternary);font-feature-settings:"tnum"}
.hf-head .hf-sp{flex:1}
.hf-icon{all:unset;box-sizing:border-box;width:24px;height:24px;border-radius:4px;display:grid;place-items:center;cursor:pointer;color:var(--ui-text-secondary)}
.hf-icon:hover{background:var(--ui-control-hover-background,color-mix(in srgb,var(--ui-base) 6%,transparent));color:var(--ui-text-primary)}
.hf-icon:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-1px}
.hf-icon svg{width:14px;height:14px}
.hf-note{flex:none;margin:0 10px 4px;padding:3px 0 4px;font-size:10.5px;line-height:1.35;color:var(--ui-text-tertiary);border-bottom:1px solid var(--ui-stroke-tertiary)}
.hf-scroll{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:0 6px 48px;scrollbar-width:thin;overscroll-behavior:contain;position:relative}
.hf-foot{flex:none;height:26px;border-top:1px solid var(--ui-stroke-tertiary);display:flex;align-items:center;justify-content:space-between;padding:0 10px;font-size:10px;color:var(--ui-text-tertiary)}
.hf-sec{border-radius:5px;margin-bottom:2px;position:relative}
.hf-sech{display:flex;align-items:center;gap:6px;width:100%;height:26px;padding:0 4px 0 0;font-size:10.24px;font-weight:600;letter-spacing:.16em;text-transform:uppercase;color:var(--ui-accent);position:sticky;top:0;z-index:3;background:var(--hf-bg,var(--ui-bg-sidebar))}
.hf-sech:hover .hf-tgl{color:color-mix(in srgb,var(--ui-accent) 80%,var(--ui-text-primary))}
.hf-tgl{all:unset;box-sizing:border-box;flex:1;min-width:0;height:100%;display:flex;align-items:center;gap:6px;padding:0 0 0 6px;cursor:pointer;border-radius:4px}
.hf-tgl:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px}
.hf-car{width:10px;height:10px;flex:none;color:var(--ui-text-tertiary);transition:transform .1s}
.hf-sec.closed .hf-car{transform:rotate(-90deg)}
.hf-gl{width:12px;height:12px;flex:none;color:var(--ui-text-tertiary)}
.hf-gl,.hf-car{margin-right:0}
.hf-sech .hf-cnt{font-weight:500;letter-spacing:.04em;color:var(--ui-text-secondary);font-feature-settings:"tnum"}
.hf-chip{all:unset;box-sizing:border-box;text-transform:none;letter-spacing:0;font-weight:500;font-size:11px;color:var(--ui-accent);padding:2px 6px;border-radius:4px;cursor:pointer;display:inline-flex;gap:4px;align-items:center;white-space:nowrap;text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:2px}
.hf-chip:hover{background:color-mix(in srgb,var(--ui-accent) 14%,transparent);text-decoration-thickness:1.5px}
.hf-chip:focus-visible{outline:2px solid var(--ui-accent)}
.hf-chip svg{width:11px;height:11px;flex:none}
.hf-secb{padding:2px 0}
.hf-sec.drop-hover{background:color-mix(in srgb,var(--ui-accent) 7%,transparent);box-shadow:inset 0 0 0 1.5px var(--ui-accent)}
.hf-sec.drop-hover .hf-sech{background:transparent;color:var(--ui-accent)}
.hf-empty{font-size:11px;color:var(--ui-text-tertiary);padding:4px 8px 8px 8px}
.hf-sortcap{font-size:10px;color:var(--ui-text-tertiary);padding:0 8px 3px}
.hf-card{position:relative;display:grid;grid-template-columns:14px minmax(0,1fr);gap:0 6px;padding:7px 4px 7px 12px;min-height:54px;border-radius:4px;background:var(--ui-bg-editor);box-shadow:inset 0 0 0 1px var(--ui-stroke-tertiary);margin:0 0 4px;cursor:pointer;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;touch-action:pan-y;-webkit-tap-highlight-color:transparent;outline:none}
.hf-card:hover{background:color-mix(in srgb,var(--ui-bg-editor) 70%,var(--ui-row-hover-background))}
.hf-card:focus-visible{box-shadow:inset 0 0 0 1.5px var(--ui-accent)}
.hf-card.is-src{opacity:.38}
/* the open chat uses the same tint as the active row in the Sessions list */
.hf-card.cur{background-image:linear-gradient(var(--ui-row-active-background),var(--ui-row-active-background))}
.hf-card.cur:focus-visible{box-shadow:inset 0 0 0 1.5px var(--ui-accent)}
.hf-card.ghost{background:color-mix(in srgb,var(--ui-accent) 7%,transparent);box-shadow:inset 0 0 0 1.5px var(--ui-accent);background-image:repeating-linear-gradient(135deg,transparent 0 6px,color-mix(in srgb,var(--ui-accent) 6%,transparent) 6px 12px);cursor:default}
.hf-card.ghost .hf-sum,.hf-card.ghost .hf-age{opacity:.7}
.hf-card.gone{opacity:.85}
.hf-card.pulse{animation:hf-pulse 1.2s ease-out}
@keyframes hf-pulse{0%{background-color:color-mix(in srgb,var(--ui-accent) 18%,var(--ui-bg-editor))}100%{background-color:var(--ui-bg-editor)}}
/* the lead cell: the host's 14 px row lead holds the SDK's SessionStatusDot (moved in by the engine, see adoptDots). The drag grabber
   replaces the dot on pointer hover only (never on keyboard focus, so the state stays visible); while dragging the source shows it too. */
.hf-lead{position:relative;display:grid;place-items:center;width:14px;height:14px;flex:none;margin-top:2px}
.hf-dw{display:grid;place-items:center;transition:opacity .12s}
.hf-gb{position:absolute;inset:0;display:grid;place-items:center;color:var(--ui-text-quaternary);opacity:0;transition:opacity .12s;cursor:grab}
.hf-gb svg{width:8px;height:12px}
@media (hover:hover){.hf-root:not(.hf-touchy) .hf-card:hover .hf-dw{opacity:0}.hf-root:not(.hf-touchy) .hf-card:hover .hf-gb{opacity:.85}}
.hf-card.is-drag .hf-dw{opacity:0}.hf-card.is-drag .hf-gb{opacity:.85}
.hf-body{min-width:0;padding-right:2px}
.hf-top{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:2px;min-height:18px}
.hf-ct{font-size:.8125rem;font-weight:500;color:var(--ui-text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.3;padding-right:4px}
.hf-tail{display:flex;align-items:center;justify-content:flex-end;gap:1px;height:18px}
.hf-age{font-size:.625rem;color:var(--ui-text-secondary);white-space:nowrap;line-height:1;font-feature-settings:"tnum"}
.hf-more{all:unset;box-sizing:border-box;flex:none;width:22px;height:20px;border-radius:4px;display:grid;place-items:center;color:var(--ui-text-secondary);cursor:pointer;opacity:0}
.hf-more svg{width:14px;height:14px}
.hf-more:hover{background:var(--ui-control-active-background)}
.hf-card:hover .hf-more,.hf-card:focus-within .hf-more,.hf-more:focus-visible,.hf-more[aria-expanded=true]{opacity:1}
.hf-more:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-1px}
.hf-sum{font-size:.6875rem;line-height:1.32;color:var(--ui-text-secondary);margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hf-root.wide .hf-sum{white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical}
.hf-sum .hf-link{all:unset;cursor:pointer;color:var(--ui-accent);text-decoration:underline;text-underline-offset:2px}
.hf-sum .hf-link:hover{text-decoration-thickness:1.5px}
.hf-sum .hf-link:focus-visible{outline:2px solid var(--ui-accent);outline-offset:1px;border-radius:2px}
/* the status glyph sits in the text column, its left edge on the title's first letter; the text follows it (4 px gap) and wraps under itself */
.hf-st{display:flex;align-items:flex-start;gap:4px;margin-top:4px;font-size:.65rem;line-height:1.3;color:var(--ui-text-secondary)}
.hf-st svg{flex:none;margin-top:1px;width:11px;height:11px;color:var(--ui-text-secondary)}
.hf-st>span{flex:1 1 0;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;min-width:0}
.hf-st .k{color:var(--ui-text-secondary)}
.hf-st.ret svg,.hf-st.due svg{color:var(--ui-accent)}
.hf-st.gone svg{display:none}
.hf-st .hf-link{all:unset;cursor:pointer;color:var(--ui-accent);margin-left:4px;text-decoration:underline;text-underline-offset:2px}
.hf-st .hf-link:hover{text-decoration-thickness:1.5px}
.hf-st .hf-link:focus-visible{outline:2px solid var(--ui-accent);border-radius:2px}
.hf-strip{position:absolute;left:6px;right:6px;z-index:20;display:grid;grid-template-columns:1fr 1fr;gap:6px;padding:6px;border-radius:7px;background:var(--ui-bg-elevated);box-shadow:var(--hf-pop-shadow);border:1px solid var(--ui-stroke-secondary)}
.hf-dz{height:54px;border:1.5px dashed var(--ui-stroke-primary);border-radius:5px;display:flex;flex-direction:column;align-items:center;justify-content:center;font-size:11px;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--ui-text-secondary);gap:1px;min-width:0}
.hf-dz small{font-weight:400;text-transform:none;letter-spacing:0;color:var(--ui-text-tertiary);font-size:10px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.hf-dz.drop-hover{border-style:solid;border-color:var(--ui-accent);background:color-mix(in srgb,var(--ui-accent) 10%,transparent);color:var(--ui-accent)}
.hf-dz.here{opacity:.5}
.hf-first{margin:18px 8px;padding:16px 14px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--ui-stroke-tertiary);background:var(--ui-bg-editor);text-align:left}
.hf-first b{display:block;font-size:13px;font-weight:600;color:var(--ui-text-primary);margin-bottom:4px}
.hf-first p{margin:0 0 12px;font-size:11.5px;color:var(--ui-text-tertiary);line-height:1.45}
.hf-skel{margin:0 0 4px;height:54px;border-radius:4px;background:linear-gradient(90deg,color-mix(in srgb,var(--ui-base) 5%,transparent),color-mix(in srgb,var(--ui-base) 9%,transparent),color-mix(in srgb,var(--ui-base) 5%,transparent));background-size:200% 100%;animation:hf-sk 1.4s linear infinite}
@keyframes hf-sk{from{background-position:200% 0}to{background-position:-200% 0}}
.hf-fail{margin:18px 8px;padding:14px;border-radius:6px;box-shadow:inset 0 0 0 1px var(--ui-stroke-tertiary);font-size:12px;color:var(--ui-text-secondary)}
.hf-fail b{display:block;color:var(--ui-text-primary);margin-bottom:3px}
.hf-fail p{margin:0 0 10px;font-size:11px;color:var(--ui-text-tertiary);word-break:break-word}
.hf-btn{all:unset;box-sizing:border-box;cursor:pointer;font-size:12px;font-weight:500;padding:6px 12px;border-radius:4px;min-height:30px;display:inline-flex;align-items:center;gap:6px;color:var(--ui-text-secondary);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ui-stroke-secondary) 70%,transparent)}
.hf-btn:hover{background:var(--ui-control-hover-background,color-mix(in srgb,var(--ui-base) 6%,transparent));color:var(--ui-text-primary)}
.hf-btn.pri{background:var(--ui-accent);color:#fff;box-shadow:none}
.hf-btn.pri:hover{background:color-mix(in srgb,var(--ui-accent) 88%,#000)}
.hf-btn[disabled]{opacity:.45;cursor:default;pointer-events:none}
.hf-btn:focus-visible{outline:2px solid var(--ui-accent);outline-offset:2px}
/* layer: everything that floats lives on <body>, so the pane can never clip it */
.hf-pop{position:fixed;z-index:2147483000;width:292px;max-width:calc(100vw - 16px);background:var(--ui-bg-elevated);border-radius:7px;box-shadow:var(--hf-pop-shadow);padding:12px;font-size:12px;color:var(--ui-text-primary);border:1px solid var(--ui-stroke-secondary)}
.hf-pop h6{margin:0 0 2px;font-size:13px;font-weight:600;color:var(--ui-text-primary)}
.hf-pop .for{font-size:11px;color:var(--ui-text-tertiary);margin-bottom:9px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.hf-pop .det{font-size:11px;color:var(--ui-text-tertiary);margin:-4px 0 9px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.hf-inp{width:100%;font:inherit;font-size:12.5px;padding:7px 9px;border-radius:5px;border:1px solid var(--ui-stroke-primary);background:color-mix(in srgb,var(--ui-base) 5%,var(--ui-bg-elevated));color:var(--ui-text-primary);outline:none;min-height:34px;color-scheme:light dark}
.hf-inp:focus{border-color:var(--ui-accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--ui-accent) 22%,transparent)}
.hf-inp::placeholder{color:var(--ui-text-quaternary)}
.hf-hlp{font-size:10.5px;color:var(--ui-text-tertiary);margin-top:5px;min-height:15px}
.hf-hlp.err{color:var(--ui-red)}
.hf-hlp.ok{font-size:12.5px;line-height:1.35;font-weight:500;color:var(--ui-text-primary)}
.hf-acts{display:flex;justify-content:flex-end;gap:6px;margin-top:10px}
.hf-prow{all:unset;box-sizing:border-box;display:flex;justify-content:space-between;align-items:center;gap:10px;width:100%;padding:7px 9px;border-radius:4px;cursor:pointer;font-size:12.5px;min-height:34px}
.hf-prow:hover,.hf-prow:focus-visible{background:var(--ui-control-active-background)}
.hf-prow:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px}
.hf-prow em{font-style:normal;font-size:11px;color:var(--ui-text-tertiary);font-feature-settings:"tnum"}
.hf-prow span{white-space:nowrap}
.hf-pop .or{font-size:10.5px;color:var(--ui-text-tertiary);padding:7px 9px 4px;border-top:1px solid var(--ui-stroke-tertiary);margin-top:4px}
.hf-addrev{all:unset;cursor:pointer;color:var(--ui-accent);font-size:11.5px;margin-top:8px;display:inline-block;padding:3px 0;min-height:24px}
.hf-addrev:hover{text-decoration:underline}
.hf-addrev:focus-visible{outline:2px solid var(--ui-accent)}
.hf-menu{position:fixed;z-index:2147483100;min-width:208px;max-width:calc(100vw - 16px);background:var(--ui-bg-elevated);border-radius:7px;box-shadow:var(--hf-pop-shadow);padding:4px;font-size:12px;border:1px solid var(--ui-stroke-secondary)}
.hf-menu button{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:8px;width:100%;padding:6px 9px;border-radius:4px;cursor:pointer;min-height:28px;color:var(--ui-text-primary);font-size:12px}
.hf-menu button svg{width:13px;height:13px;color:var(--ui-text-tertiary);flex:none}
.hf-menu button:hover,.hf-menu button:focus-visible{background:var(--ui-control-active-background)}
.hf-menu button:focus-visible{outline:none;box-shadow:inset 0 0 0 1.5px var(--ui-accent)}
.hf-menu button[disabled]{opacity:.45;cursor:default}
.hf-menu button .k{margin-left:auto;color:var(--ui-text-tertiary);font-size:10.5px}
.hf-menu hr{border:0;height:1px;background:var(--ui-stroke-tertiary);margin:4px 2px}
.hf-menu .mh{font-size:10px;font-weight:600;letter-spacing:.05em;text-transform:uppercase;color:var(--ui-text-secondary);padding:3px 9px 2px}
.hf-menu .hint{font-size:10.5px;color:var(--ui-text-tertiary);padding:0 9px 4px 30px;line-height:1.35;max-width:230px}
.hf-pick{width:300px}
.hf-pick .hf-list{max-height:min(320px,calc(100vh - 220px));overflow-y:auto;margin:8px -4px 0;padding:0 4px}
.hf-pick .hf-row{all:unset;box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 8px;width:100%;padding:6px 8px;border-radius:4px;cursor:pointer;min-height:40px;align-items:center}
.hf-pick .hf-row:hover,.hf-pick .hf-row:focus-visible,.hf-pick .hf-row[aria-selected=true]{background:var(--ui-control-active-background)}
.hf-pick .hf-row:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-2px}
.hf-pick .t{font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:var(--ui-text-primary)}
.hf-pick .m{font-size:10px;color:var(--ui-text-tertiary);font-feature-settings:"tnum"}
.hf-pick .s{grid-column:1/3;font-size:10.5px;color:var(--ui-accent);font-weight:600}
.hf-pick .none{font-size:11.5px;color:var(--ui-text-tertiary);padding:14px 6px;text-align:center}
.hf-dest{display:grid;grid-template-columns:repeat(4,1fr);gap:2px;padding:2px;border-radius:5px;background:var(--ui-bg-tertiary);margin-top:8px}
.hf-dest button{all:unset;box-sizing:border-box;cursor:pointer;text-align:center;padding:4px 2px;border-radius:3.5px;font-size:11px;font-weight:500;color:var(--ui-text-secondary);min-height:26px;display:grid;place-items:center}
.hf-dest button[aria-pressed=true]{background:var(--ui-bg-elevated);box-shadow:0 1px 2px rgba(0,0,0,.1),inset 0 0 0 1px var(--ui-stroke-tertiary);color:var(--ui-text-primary)}
.hf-dest button:focus-visible{outline:2px solid var(--ui-accent);outline-offset:-1px}
.hf-toast{position:fixed;z-index:2147483200;display:flex;align-items:center;flex-wrap:wrap;gap:2px 10px;padding:8px 8px 8px 12px;border-radius:7px;background:#232329;color:#f3f3f7;border:1px solid rgba(255,255,255,.08);font-size:12px;line-height:1.35;box-shadow:0 8px 24px rgba(0,0,0,.32);animation:hf-tin .16s ease-out}
:root.dark .hf-toast{background:#34343d;border-color:rgba(255,255,255,.14)}
@keyframes hf-tin{from{transform:translateY(6px);opacity:0}to{transform:none;opacity:1}}
.hf-toast span{flex:1 1 auto;min-width:0}
.hf-toast span b{font-weight:600}
.hf-toast button{all:unset;flex:none;cursor:pointer;color:#fff;background:rgba(255,255,255,.16);font-weight:600;padding:4px 10px;border-radius:4px;min-height:26px;display:inline-flex;align-items:center}
.hf-toast button:hover{background:rgba(255,255,255,.26)}
.hf-toast button:focus-visible{outline:2px solid #fff}
.hf-clone{position:fixed;left:0;top:0;z-index:2147483300;pointer-events:none;transform-origin:0 0;opacity:.94;box-shadow:0 10px 28px rgba(30,20,70,.35);border-radius:4px;background:var(--ui-bg-editor)}
.hf-clone .hf-card{margin:0;box-shadow:inset 0 0 0 1.5px var(--ui-accent)}
.hf-clone .hf-more{display:none}
.hf-clone .hf-gb{opacity:.85}
body.hf-dragging,body.hf-dragging *{cursor:grabbing!important}
.hf-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.hf-glyph{display:inline-grid;place-items:center;width:14px;height:14px;color:var(--ui-accent);flex:none}
.hf-glyph svg{width:12px;height:12px}
.hf-touchy .hf-more{position:static;opacity:1;width:44px;height:44px;margin:-14px -10px -14px -2px;background:transparent}
.hf-touchy .hf-top{grid-template-columns:minmax(0,1fr) auto}
.hf-touchy .hf-tail{display:flex;align-items:center;height:auto}
/* touch has no hover, so the grabber cannot replace the dot: the 28 px lead stays the drag handle, with the dot on the title line and a faint grabber under it */
.hf-touchy .hf-card{grid-template-columns:28px minmax(0,1fr);gap:0 4px;padding:7px 4px 7px 0}
.hf-touchy .hf-lead{width:28px;height:auto;align-self:stretch;margin:-7px 0;padding:7px 0 0;display:flex;flex-direction:column;align-items:center;justify-content:flex-start;touch-action:none;cursor:grab}
.hf-touchy .hf-dw{order:1;height:18px}
.hf-touchy .hf-gb{order:2;position:static;opacity:.7;margin-top:auto;margin-bottom:8px;width:auto;height:auto}
.hf-touchy .hf-sech{height:44px}
.hf-touchy .hf-icon{width:44px;height:44px}
@media (prefers-reduced-motion:reduce){.hf-card.pulse,.hf-skel,.hf-toast{animation:none}.hf-car{transition:none}.hf-dw,.hf-gb{transition:none}}
/* Focus > in the Desktop's session menu: the panel sits inside the host's own menu element, which clips overflow while closed */
[data-hf-rm]{position:relative}
[data-hf-rm][data-hf-rm-open]{overflow:visible!important}
[data-hf-sub] .hf-rm-check{margin-left:auto;color:var(--ui-text-primary)!important}
`

// ============================================================================ helpers
const ID = 'hermes-focus'
const ST = ['now', 'waiting', 'snoozed', 'backlog']
const LABEL = { now: 'Now', waiting: 'Waiting', snoozed: 'Snoozed', backlog: 'Backlog' }
const EMPTY = { now: 'Nothing to act on now', waiting: 'Nothing waiting on someone', snoozed: 'Nothing scheduled to return', backlog: 'Nothing parked for later' }
const MIN = 60000, HR = 3600000, DAY = 86400000
const enc = encodeURIComponent
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const P = {
  waiting: '<path d="M4 2h8M4 14h8M5 2v3.2L8 8l-3 2.8V14M11 2v3.2L8 8l3 2.8V14"/>',
  snoozed: '<circle cx="8" cy="8" r="6"/><path d="M8 4.6V8l2.4 1.6"/>',
  backlog: '<path d="M2 9.5l1.8-5.5h8.4L14 9.5V13H2zM2 9.5h3.8l.9 1.8h2.6l.9-1.8H14"/>',
  now: '<circle cx="8" cy="8" r="2.6" fill="currentColor"/><circle cx="8" cy="8" r="6"/>',
  ret: '<path d="M3 8a5 5 0 1 0 1.6-3.7M3 2.5v3h3"/><path d="M8 5.4V8l1.8 1.1"/>',
  more: '<circle cx="3" cy="8" r="1.3" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none"/><circle cx="13" cy="8" r="1.3" fill="currentColor" stroke="none"/>',
  caret: '<path d="M3 5.5l5 5 5-5"/>',
  check: '<path d="M3 8.5l3 3 7-7"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  chat: '<path d="M2.5 3h11v7.5H8L5 13.5v-3H2.5z"/>',
  pencil: '<path d="M3 13l.6-3L10.8 2.8a1.4 1.4 0 0 1 2 2L5.6 12z"/>',
  move: '<path d="M2 8h11M9 4l4 4-4 4"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3"/>',
  focus: '<circle cx="8" cy="8" r="5.5"/><circle cx="8" cy="8" r="2" fill="currentColor"/>',
  remove: '<path d="M4 4l8 8M12 4l-8 8"/>'
}
const ic = (n, cls) => n === 'grip'
  ? `<svg class="${cls || ''}" viewBox="0 0 8 12" fill="currentColor" aria-hidden="true"><circle cx="2" cy="2" r="1"/><circle cx="6" cy="2" r="1"/><circle cx="2" cy="6" r="1"/><circle cx="6" cy="6" r="1"/><circle cx="2" cy="10" r="1"/><circle cx="6" cy="10" r="1"/></svg>`
  : `<svg class="${cls || ''}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n]}</svg>`

// ---- dates ----
// Everything is calendar arithmetic on (year, month, day) first and only then a local wall-clock time, which is checked
// for gaps (clocks skip ahead) and folds (clocks go back). Nothing is normalised silently: what the preview shows is
// exactly what is stored, or the field shows an error.
const MO = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MON = MO.map(x => x.toLowerCase())
const pad2 = n => String(n).padStart(2, '0')
const sod = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime() }
const fmtT = t => { const d = new Date(t); let h = d.getHours(); const m = d.getMinutes(); const ap = h < 12 ? 'am' : 'pm'; h = h % 12 || 12; return m ? h + ':' + String(m).padStart(2, '0') + '\u00a0' + ap : h + '\u00a0' + ap }
const fmtD = (t, now) => { const d = new Date(t); if (sod(t) === sod(now)) return 'Today'; return WD[d.getDay()] + ', ' + MO[d.getMonth()] + ' ' + d.getDate() }
const fmtW = (t, now) => fmtD(t, now) + ' \u00b7 ' + fmtT(t)
const fmtFull = t => { const d = new Date(t); return MO[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear() + ', ' + fmtT(t) }
const tzName = t => { try { return new Intl.DateTimeFormat('en', { timeZoneName: 'short' }).formatToParts(new Date(t)).find(p => p.type === 'timeZoneName').value } catch (e) { return '' } }
const tzSuffix = ts => { const z = tzName(ts); return z ? ' (' + z + ')' : '' } // always shown: the zone is part of what is stored
// review days are YYYY-MM-DD strings (the server judges "due" in the profile's zone)
const dayParts = day => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || ''); return m ? [+m[1], +m[2] - 1, +m[3]] : null }
const dayStr = (y, m, d) => y + '-' + pad2(m + 1) + '-' + pad2(d)
const localToday = now => { const d = new Date(now); return dayStr(d.getFullYear(), d.getMonth(), d.getDate()) }
const dayNum = day => { const p = dayParts(day); return p ? Math.round(Date.UTC(p[0], p[1], p[2]) / DAY) : NaN }
const fmtDay = (day, today) => { const p = dayParts(day); if (!p) return ''; const t = new Date(Date.UTC(p[0], p[1], p[2])); const tp = dayParts(today); return WD[t.getUTCDay()] + ', ' + MO[t.getUTCMonth()] + ' ' + t.getUTCDate() + (tp && tp[0] !== p[0] ? ', ' + p[0] : '') }
const dayText = day => { const p = dayParts(day); return p ? MON[p[1]] + ' ' + p[2] + ' ' + p[0] : '' } // what the Edit box is pre-filled with: parses back to the same day
const age = (t, now) => { if (t == null) return ''; const m = Math.max(0, Math.round((now - t) / MIN)); if (m < 1) return 'now'; if (m < 60) return m + 'm'; const h = Math.round(m / 60); if (h < 24) return h + 'h'; return Math.round(h / 24) + 'd' }
const civilAdd = (y, m, d, n) => { const t = new Date(Date.UTC(y, m, d + n)); return [t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate()] }
const validCivil = (y, m, d) => { if (!(y >= 1970 && y <= 9999) || m < 0 || m > 11 || d < 1 || d > 31) return false; const t = new Date(Date.UTC(y, m, d)); return t.getUTCFullYear() === y && t.getUTCMonth() === m && t.getUTCDate() === d }
// a local wall-clock time as an instant: { ts } | { gap } (does not exist) | { fold } (happens twice)
function wallTime(y, m, d, h, mi) {
  const t = new Date(y, m, d, h, mi, 0, 0)
  const same = x => x.getFullYear() === y && x.getMonth() === m && x.getDate() === d && x.getHours() === h && x.getMinutes() === mi
  if (!same(t)) return { gap: true }
  for (const k of [30, 60, 90, 120]) for (const sg of [-1, 1]) { const o = new Date(t.getTime() + sg * k * MIN); if (same(o)) return { fold: true } }
  return { ts: t.getTime() }
}
const E_TIME = 'That time doesn\u2019t look right.', E_DATE = 'That date doesn\u2019t exist.', E_PAST = 'That time has already passed.'
const E_GAP = 'That time doesn\u2019t exist: clocks skip ahead then. Pick another time.', E_FOLD = 'That time happens twice: clocks go back then. Pick another time.'
const E_CANT = 'Can\u2019t read that yet. Try \u201cfri 3pm\u201d, \u201cdec 15\u201d or \u201cin 3 days\u201d.'
// parseWhen(text, now, dateOnly): { ts, day } for a snooze time, { day } for a review day, { err }, or null for empty text
function parseWhen(txt, now, dateOnly) {
  let s = (txt || '').toLowerCase().trim().replace(/\s+/g, ' ')
  if (!s) return null
  let h = 9, mi = 0, timeSet = false
  let m = s.match(/(?:\bat\s*)?\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/)
  if (m) { const hh = +m[1], mm = +(m[2] || 0); if (hh < 1 || hh > 12 || mm > 59) return { err: E_TIME }; h = hh % 12 + (m[3] === 'pm' ? 12 : 0); mi = mm; timeSet = true; s = s.replace(m[0], ' ').trim() }
  else { m = s.match(/(?:\bat\s*)?\b(\d{1,2}):(\d{2})\b/); if (m) { h = +m[1]; mi = +m[2]; if (h > 23 || mi > 59) return { err: E_TIME }; timeSet = true; s = s.replace(m[0], ' ').trim() } }
  s = s.replace(/\s+/g, ' ').replace(/^(on|by|at)\s+/, '').trim()
  const nd = new Date(now), cy = nd.getFullYear(), cm = nd.getMonth(), cd = nd.getDate(), dow = nd.getDay()
  let civil = null, yearless = null, m2
  if ((m2 = s.match(/^in (\d+) ?(min|minute|minutes|hour|hours|hr|hrs|day|days|week|weeks)$/))) {
    const n = +m2[1], u = m2[2]
    if (/^(min|hour|hr)/.test(u)) {
      if (dateOnly) return { err: 'Pick a day, e.g. \u201cfri\u201d or \u201cdec 15\u201d.' }
      if (timeSet) return { err: 'Use \u201cin ' + n + ' ' + u + '\u201d or a time of day, not both.' }
      const ts = now + n * (/^min/.test(u) ? MIN : HR); return ts <= now ? { err: E_PAST } : { ts, day: localToday(ts) }
    }
    civil = civilAdd(cy, cm, cd, n * (/^day/.test(u) ? 1 : 7))
  } else if (s === 'today' || s === 'tonight') { if (!timeSet && !dateOnly) return { err: 'Add a time, e.g. \u201ctoday 5pm\u201d.' }; civil = [cy, cm, cd] }
  else if (s === 'tomorrow' || s === 'tmrw') civil = civilAdd(cy, cm, cd, 1)
  else if (s === 'next week') { let add = (8 - dow) % 7; if (add === 0) add = 7; civil = civilAdd(cy, cm, cd, add) }
  else if ((m2 = s.match(/^(?:next |this )?(sun|mon|tue|wed|thu|fri|sat)[a-z]*$/))) {
    const wd = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].indexOf(m2[1]); let add = (wd - dow + 7) % 7; if (add === 0) add = 7; civil = civilAdd(cy, cm, cd, add)
  } else if ((m2 = s.match(/^(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.? (\d{1,2})|(\d{1,2})(?:st|nd|rd|th)? (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*)(?:st|nd|rd|th)?(?:,? (\d{4}))?$/))) {
    const mon = MON.indexOf(m2[1] || m2[4]), day = +(m2[2] || m2[3]), yr = m2[5] ? +m2[5] : null
    if (yr != null) { if (!validCivil(yr, mon, day)) return { err: E_DATE }; civil = [yr, mon, day] } else yearless = [mon, day]
  } else if ((m2 = s.match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/))) {
    const mon = +m2[1] - 1, day = +m2[2]; let yr = m2[3] ? +m2[3] : null
    if (yr != null && yr < 100) yr += 2000
    if (yr != null) { if (!validCivil(yr, mon, day)) return { err: E_DATE }; civil = [yr, mon, day] } else { if (mon < 0 || mon > 11) return { err: E_DATE }; yearless = [mon, day] }
  } else if ((m2 = s.match(/^(\d{4})-(\d{2})-(\d{2})$/))) {
    const yr = +m2[1], mon = +m2[2] - 1, day = +m2[3]; if (!validCivil(yr, mon, day)) return { err: E_DATE }; civil = [yr, mon, day]
  } else return { err: E_CANT }
  const today = dayStr(cy, cm, cd)
  if (yearless) {
    // the next time this month and day comes around (so 2/29 waits for the next leap year instead of becoming March 1)
    let found = null
    for (let y = cy; y <= cy + 8 && !found; y++) {
      if (!validCivil(y, yearless[0], yearless[1])) continue
      if (dateOnly) { if (dayStr(y, yearless[0], yearless[1]) >= today) found = [y, yearless[0], yearless[1]] }
      else { const w = wallTime(y, yearless[0], yearless[1], h, mi); if (w.gap) return { err: E_GAP }; if (w.fold) return { err: E_FOLD }; if (w.ts > now) found = [y, yearless[0], yearless[1]] }
    }
    if (!found) return { err: E_DATE }
    civil = found
  }
  const day = dayStr(civil[0], civil[1], civil[2])
  if (dateOnly) return day < today ? { err: 'That day has already passed.' } : { day }
  const w = wallTime(civil[0], civil[1], civil[2], h, mi)
  if (w.gap) return { err: E_GAP }
  if (w.fold) return { err: E_FOLD }
  return w.ts <= now ? { err: E_PAST } : { ts: w.ts, day }
}
const parseDate = (txt, now) => parseWhen(txt, now, false)
const parseDay = (txt, now) => parseWhen(txt, now, true)
const tomorrow9 = n => { const nd = new Date(n), c = civilAdd(nd.getFullYear(), nd.getMonth(), nd.getDate(), 1), w = wallTime(c[0], c[1], c[2], 9, 0); return w.ts != null ? w.ts : new Date(c[0], c[1], c[2], 10, 0).getTime() }
const nextMon9 = n => { const nd = new Date(n); let add = (8 - nd.getDay()) % 7; if (add === 0) add = 7; const c = civilAdd(nd.getFullYear(), nd.getMonth(), nd.getDate(), add), w = wallTime(c[0], c[1], c[2], 9, 0); return w.ts != null ? w.ts : new Date(c[0], c[1], c[2], 10, 0).getTime() }

// ---- HTTP errors come back as `${status}: ${body}` (browser) or wrapped in an IPC message (Electron) ----
function parseErr(e) {
  const out = { status: e && e.status || 0, code: '', detail: '', field: '', item: null, body: null }
  let raw = e && (e.body || e.message) || String(e || '')
  if (typeof raw !== 'string') raw = String(raw)
  const m = raw.match(/(?:^|\D)(\d{3}): ?(\{[\s\S]*\})\s*$/) || raw.match(/()(\{[\s\S]*\})\s*$/)
  if (m) {
    if (!out.status && m[1]) out.status = +m[1]
    try { const j = JSON.parse(m[2]); out.body = j; out.code = j.error || ''; out.detail = j.detail || ''; out.field = j.field || ''; out.item = j.item || null } catch (_) { /* not JSON */ }
  }
  if (!out.status) { const n = raw.match(/(?:^|\D)(\d{3}):/); if (n) out.status = +n[1] }
  if (!out.detail) out.detail = (raw || 'Something went wrong').replace(/^Error invoking remote method '[^']+': (Error: )?/, '').slice(0, 160)
  return out
}
const nb = note => { const t = String(note || '').trim(), i = t.indexOf(' '); return i < 0 ? esc(t) : '<span style="white-space:nowrap">' + esc(t.slice(0, i)) + '</span>' + esc(t.slice(i)) }

// ---- card + popover markup ----
function statusLine(it, now, today) {
  if (!it.exists) return ''
  if (it.status === 'now' && it.returned_at != null) {
    const w = sod(it.returned_at) === sod(now) ? fmtT(it.returned_at) : fmtD(it.returned_at, now)
    return `<div class="hf-st ret">${ic('ret')}<span style="white-space:nowrap">Snooze ended <span class="k" style="font-weight:400">\u00b7 ${esc(w)}</span></span></div>`
  }
  if (it.status === 'waiting') return `<div class="hf-st">${ic('waiting')}<span><span class="k" style="white-space:nowrap">Waiting on \u00b7&nbsp;</span>${nb(it.note)}</span></div>`
  if (it.status === 'snoozed') return `<div class="hf-st">${ic('snoozed')}<span>Until ${esc(fmtW(it.until, now).replace(/^Today/, 'today'))}</span></div>`
  if (it.status === 'backlog') {
    let due = false, r = ''
    if (it.review_day) { const d = dayNum(it.review_day) - dayNum(today); due = d <= 0; r = d === 0 ? 'Review today' : d < 0 ? 'Review overdue' : 'Review ' + fmtDay(it.review_day, today) }
    const parts = [r ? `<span class="k" style="white-space:nowrap;${due ? 'color:inherit;font-weight:600' : ''}">${r}</span>` : '', it.note ? nb(it.note) : ''].filter(Boolean).join(' \u00b7 ')
    return `<div class="hf-st${due ? ' due' : ''}">${ic('backlog')}<span>${parts}</span></div>`
  }
  return ''
}
function cardLabel(it, now, today, dot) {
  const st = !it.exists ? 'Chat no longer exists' : it.status === 'waiting' ? 'Waiting on ' + it.note : it.status === 'snoozed' ? 'Snoozed until ' + fmtW(it.until, now) : it.status === 'backlog' ? 'Backlog. ' + [it.note, it.review_day ? 'Review ' + fmtDay(it.review_day, today) : ''].filter(Boolean).join('. ') : it.returned_at != null ? 'Snooze ended' : 'Now'
  return `${it.title}. ${dot ? dot + '. ' : ''}${st}. ${it.last_activity != null ? 'Last activity ' + fmtFull(it.last_activity) : ''}`
}
function cardTip(it, now, today, o) {
  o = o || {}
  const L = [it.title]
  if (o.dot) L.push(o.dot) // the state sentence the SDK dot carries (Sessions shows it as the dot's tooltip)
  if (it.summary && it.summary.text && o.sumOn) L.push(it.summary.text)
  if (it.exists) {
    if (it.status === 'waiting') L.push('Waiting on: ' + it.note)
    if (it.status === 'snoozed') L.push('Snoozed until ' + fmtFull(it.until))
    if (it.status === 'backlog') { if (it.note) L.push('Backlog: ' + it.note); if (it.review_day) L.push('Review ' + fmtDay(it.review_day, today)) }
    if (it.returned_at != null) L.push('Snooze ended ' + fmtFull(it.returned_at))
  }
  if (it.last_activity != null) L.push('Last activity: ' + fmtFull(it.last_activity))
  return L.join('\n')
}
// The lead cell (also the drag handle). ``slot`` marks where the engine puts the live SDK dot; a deleted chat gets an empty lead, so its title does not jump.
const leadHTML = (it, slot) => `<span class="${LEAD} hf-lead"${slot ? ` data-hf-slot="${esc(it.id)}"` : ''}><span class="hf-gb" aria-hidden="true">${ic('grip')}</span></span>`
function cardHTML(it, o) {
  o = o || {}; const now = o.now, today = o.today
  let sum
  const gen = '<button type="button" class="hf-link" data-gen="' + esc(it.id) + '">Retry</button>'
  if (!it.exists || !o.sumOn) sum = '' // summaries off: the card simply has no summary line
  else if (it.summary && it.summary.text) sum = '<div class="hf-sum" title="' + esc(it.summary.text) + '">' + esc(it.summary.text) + '</div>'
  else if (it._summarizing || it.summarizing) sum = '<div class="hf-sum">Summarizing\u2026</div>'
  else if (it._sumError || it.summary_failed) sum = '<div class="hf-sum">Couldn\u2019t summarize \u00b7 ' + gen + '</div>'
  else if (!it.msg_count) sum = '<div class="hf-sum">No messages yet</div>'
  else sum = '<div class="hf-sum">Summarizing\u2026</div>' // queued: the background pass picks it up within a poll or two
  const st = it.exists ? statusLine(it, now, today) : '<div class="hf-st gone"><span>Deleted from Sessions \u00b7<button type="button" class="hf-link" data-rm="' + esc(it.id) + '">Remove from Focus</button></span></div>'
  return `<div class="hf-card${o.cls ? ' ' + o.cls : ''}${o.cur ? ' cur' : ''}${it.exists ? '' : ' gone'}" role="listitem" tabindex="0" data-id="${esc(it.id)}" aria-label="${esc(cardLabel(it, now, today, o.dot))}" title="${esc(cardTip(it, now, today, o))}">` +
    leadHTML(it, o.slot) +
    `<div class="hf-body"><div class="hf-top"><span class="hf-ct">${esc(it.title)}</span>` +
    `<span class="hf-tail"><span class="hf-age" title="Last activity: ${it.last_activity != null ? esc(fmtFull(it.last_activity)) : 'unknown'}">${age(it.last_activity, now)}</span>` +
    `<button type="button" class="hf-more" data-more aria-label="Actions for ${esc(it.title)}" aria-haspopup="menu">${ic('more')}</button></span></div>` +
    sum + st + '</div></div>'
}
function popHTML(kind, o) {
  o = o || {}; const now = o.now, edit = o.mode === 'edit', ok = o.err ? 'Retry' : edit ? 'Save' : null
  const forL = `<div class="for">\u201c${esc(o.forTitle || '')}\u201d</div>` + (o.detail ? `<div class="det">${esc(o.detail)}</div>` : '')
  const acts = label => `<div class="hf-acts"><button type="button" class="hf-btn" data-pc="cancel">Cancel</button><button type="button" class="hf-btn pri" data-pc="ok"${o.value || o.fixedTs || o.err ? '' : ' disabled'}>${ok || label}</button></div>`
  if (kind === 'waiting') {
    return `<div class="hf-pop" role="dialog" aria-label="Waiting note"><h6>${edit ? 'Edit waiting note' : 'What are you waiting on?'}</h6>${forL}` +
      `<input class="hf-inp" data-f="note" maxlength="90" placeholder="Sam\u2019s revised budget" value="${esc(o.value || '')}" aria-label="What are you waiting on?" autocomplete="off">` +
      `<div class="hf-hlp${o.err ? ' err' : ''}" data-hlp>${esc(o.err || 'Required. One short line, shown on the card.')}</div>${acts('Move to Waiting')}</div>`
  }
  if (kind === 'snoozed') {
    const h1 = now + HR, t9 = tomorrow9(now), m9 = nextMon9(now)
    return `<div class="hf-pop" role="dialog" aria-label="Snooze"><h6>${edit ? 'Reschedule' : 'Bring back when?'}</h6>${forL}` +
      `<button type="button" class="hf-prow" data-preset="${h1}"><span>In 1 hour</span><em>${fmtW(h1, now)}</em></button>` +
      `<button type="button" class="hf-prow" data-preset="${t9}"><span>Tomorrow 9 am</span><em>${fmtW(t9, now)}</em></button>` +
      `<button type="button" class="hf-prow" data-preset="${m9}"><span>Next Mon 9 am</span><em>${fmtW(m9, now)}</em></button>` +
      `<div class="or">Or type a date</div>` +
      `<input class="hf-inp" data-f="date" placeholder="fri 3pm \u00b7 dec 15 \u00b7 in 3 days" value="${esc(o.value || '')}" aria-label="Type a date" autocomplete="off">` +
      `<div class="hf-hlp${o.err ? ' err' : ''}" data-hlp>${esc(o.err || 'Required. Shows the resolved day, time and time zone.')}</div>${acts(edit ? 'Save' : 'Snooze')}</div>`
  }
  const rev = o.showReview
  return `<div class="hf-pop" role="dialog" aria-label="Backlog context"><h6>${edit ? 'Edit backlog context' : 'When or why should this come back?'}</h6>${forL}` +
    `<input class="hf-inp" data-f="note" maxlength="120" placeholder="After the Q1 plan is approved" value="${esc(o.value || '')}" aria-label="When or why should this come back?" autocomplete="off">` +
    (rev ? `<input class="hf-inp" data-f="review" style="margin-top:7px" placeholder="Review day: dec 15 \u00b7 next fri" value="${esc(o.review || '')}" aria-label="Review date" autocomplete="off">` : '<button type="button" class="hf-addrev" data-addrev>+ Add review date</button>') +
    `<div class="hf-hlp${o.err ? ' err' : ''}" data-hlp>${esc(o.err || 'A note or a review date is enough. Not both.')}</div>${acts('Move to Backlog')}</div>`
}

// ============================================================================ the engine
let engine = null
let paneVisible = null
const clone = o => JSON.parse(JSON.stringify(o))

// ---- scope: (connection, profile, activation epoch). Everything the user starts (a read, a queued write, a summary, a menu,
// a toast button, an Undo) captures the scope generation when it is created and is discarded, never applied, if the scope
// has moved on by the time it would run or settle. The check reads the live scope every time, so it holds even when the
// pane is hidden or no subscription fired.
class Stale extends Error { constructor() { super('scope changed'); this.stale = true } }
const isStale = e => !!(e && (e.stale || e instanceof Stale))
const atomGet = a => { try { return a && typeof a.get === 'function' ? a.get() : '' } catch (_) { return '' } }
const epochNow = () => { try { return SDK.gatewayActivationEpoch() } catch (_) { return -1 } }
const focusedNow = () => { const v = atomGet(host.state && host.state.focusedStoredSessionId); return typeof v === 'string' && v ? v : null } // what the SDK says is focused RIGHT NOW (never a cached copy)
// The focused chat's owner as the SDK publishes it: the exact (connection, profile) that owns it, or null when that is unresolved or
// ambiguous (and also on a Desktop that does not publish it: then nothing is assumed). Tile focus moves without switching the active
// gateway, so a focused id alone says nothing about which board it belongs to.
const focusedOwnerNow = () => { try { const a = host.state && host.state.focusedSessionOwner; const o = a && typeof a.get === 'function' ? a.get() : null; return o && typeof o.connectionId === 'string' && typeof o.profile === 'string' && o.connectionId.trim() && o.profile.trim() ? { connectionId: o.connectionId.trim(), profile: o.profile.trim().toLowerCase() } : null } catch (_) { return null } }
const boardOwnerNow = () => ({ connectionId: String(atomGet(host.state && host.state.connectionId)).trim(), profile: String(atomGet(host.state && host.state.profile)).trim().toLowerCase() })
const sameOwner = (a, b) => !!a && !!b && !!a.connectionId && !!a.profile && a.connectionId === b.connectionId && a.profile === b.profile
const FOREIGN_CHAT = 'That chat belongs to another profile. Open its profile to add it.'
const scopeNow = () => [atomGet(host.state && host.state.connectionId), atomGet(host.state && host.state.profile), epochNow()].join('\u0001')

// Each engine owns the SDK context it was registered with and a lifetime: once disposed it is dead for good, so nothing it
// started (a queued write, a timer, a click handler) can run through a later registration that happens to share the scope.
class Focus {
  constructor(ctx) {
    this.ctx = ctx; this.dead = false; this.mem = {}
    this.items = []; this.rev = 0; this.status = 'loading'; this.err = ''; this.root = null; this.visible = false
    this.focusedId = null; this.subs = new Set(); this.q = Promise.resolve(); this.writes = 0; this.pending = null
    this.scope = scopeNow(); this.gen = 0; this.cyc = null; this.summ = null; this.today = null; this.sessionsOk = true
    this.ui = Object.assign({ open: { now: true, waiting: false, snoozed: false, backlog: false }, doneHint: true }, this.sget('ui', null) || {})
    this.ui.open = Object.assign({ now: true, waiting: false, snoozed: false, backlog: false }, this.ui.open || {})
    this._mv = e => this.onMove(e); this._up = e => this.onUp(e); this._cn = e => this.onCancelPtr(e)
    this.seenReturned = null
    this.holder = null; this.moved = new Map(); this.dotKey = this.gen + '\u0002'; this.dotSubs = new Set(); this._ids = null; this.dmo = null
    this.touchy = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
    this.rm = new RowMenu(this)
    this.mkLayer()
  }
  // ---------------------------------------------------------------- scope fence
  syncScope() { if (this.dead) return this.gen; const s = scopeNow(); if (s !== this.scope) { this.scope = s; this.gen++; this.scopeChanged() } return this.gen }
  // A DOM event is honoured only if the scope has not moved since the DOM it came from was drawn (the check runs BEFORE any id is read from it).
  evOk() { const g0 = this.gen, g = this.syncScope(); return !this.dead && g === g0 && (!this.root || this.root.dataset.hfGen === String(g)) }
  act() { return this.syncScope() }
  alive(act) { return !this.dead && this.syncScope() === act }
  // Everything the user had open in the old scope is discarded, a pointer that is only held down included (no drag, no long-press
  // timer survives), and the user is told once that nothing was changed.
  scopeChanged() {
    const had = !!(this.drag || this.pop || this.menuEl || this.pick)
    this.items = []; this.rev = 0; this.status = 'loading'; this.err = ''; this.seenReturned = null; this.pending = null
    this.q = Promise.resolve(); this.writes = 0; this.settleCycle(); this.cycleCalls = 0
    this.flashIds = null; this.peek = null; this.ghost = null; this.lastSess = null; this.summ = null; this.today = null; this.sessionsOk = true
    this.endPd(); this.closeAll(true); this.clearToast(); this.focusedId = focusedNow()
    if (this.rm) this.rm.restart() // the Focus > item injected into the Desktop's session menu belongs to the old scope
    this.emit(); this.render()
    if (had) this.say('Focus switched profile; nothing was changed.')
    // Read the new scope's board now, visible or not: the session menu's Focus > item and the Sessions row glyphs need it, and the pane
    // usually sits hidden behind Sessions. (The Desktop bumps the activation epoch on every ensureGatewayForProfile call, so this runs
    // often; reading only while visible left the board 'loading' for good and Focus > gone until a plugin reload.)
    this.refresh()
  }
  // Periodic / window-focus refresh: always while the pane is shown, and whenever the board is not loaded (a scope change or a failed
  // read while hidden), so nothing that depends on it stays dark.
  tick() { this.syncScope(); if ((this.visible || this.status !== 'ready') && document.visibilityState !== 'hidden') this.refresh() }
  // The read in flight and everyone waiting on it belong to ONE scope generation; a new scope starts with no cycle, and the old
  // cycle's waiters are answered (false) exactly once, here, and never again by the old read when it finally settles.
  settleCycle() { const c = this.cyc; this.cyc = null; if (c) { const w = c.waiters; c.waiters = []; c.dead = true; w.forEach(f => f(false)) } }
  // ---------------------------------------------------------------- layer (body-level live region + floating UI)
  mkLayer() {
    this.live = document.createElement('div'); this.live.className = 'hf-sr hf-layer'; this.live.setAttribute('aria-live', 'polite'); this.live.setAttribute('role', 'status')
    document.body.appendChild(this.live)
  }
  say(msg) { this.live.textContent = ''; setTimeout(() => { this.live.textContent = msg }, 30) }
  destroy() {
    this.dead = true; this.gen++; this.q = Promise.resolve(); this.writes = 0; this.pending = null; this.settleCycle()
    this.closeAll(true); if (this.live) this.live.remove(); this.clearToast(); this.endPd(); this.subs.clear(); if (this.rm) this.rm.stop()
    this.parkDots(); if (this.dmo) { this.dmo.disconnect(); this.dmo = null } this.dotSubs.clear(); this.holder = null
  }
  // ---------------------------------------------------------------- store (for the sessionRow glyph)
  subscribe(fn) { this.subs.add(fn); return () => this.subs.delete(fn) }
  version = 0
  emit() { this.version++; this.subs.forEach(f => { try { f() } catch (_) { /* ignore */ } }) }
  getVersion = () => this.version
  byId(id) { return this.items.find(i => i.id === id || (i.lineage && i.lineage.includes(id))) }
  by(id) { return this.items.find(i => i.id === id) }
  list(st) {
    const a = this.items.filter(i => i.status === st)
    const act = x => x.last_activity == null ? 0 : x.last_activity
    const cmp = st === 'snoozed' ? (x, y) => (x.until - y.until) || (act(y) - act(x)) || (x.id < y.id ? -1 : 1) : (x, y) => (act(y) - act(x)) || (x.id < y.id ? -1 : 1)
    return a.sort(cmp)
  }
  count(st) { return this.items.filter(i => i.status === st).length }
  todayStr() { return this.today || localToday(Date.now()) }
  nRet() { return this.items.filter(i => i.status === 'now' && i.returned_at != null).length }
  nRev() { const t = this.todayStr(); return this.items.filter(i => i.status === 'backlog' && i.review_day && i.review_day <= t).length }
  sumOn() { return !!(this.summ && this.summ.enabled) }
  saveUi() { this.sset('ui', { open: this.ui.open, doneHint: this.ui.doneHint }) }
  sget(k, d) { try { return this.ctx && this.ctx.storage ? this.ctx.storage.get(k, d) : (k in this.mem ? this.mem[k] : d) } catch (_) { return d } }
  sset(k, v) { try { if (this.ctx && this.ctx.storage) this.ctx.storage.set(k, v); else this.mem[k] = v } catch (_) { this.mem[k] = v } }
  // ---------------------------------------------------------------- lifecycle
  attach(root, holder) {
    this.root = root; this.holder = holder || null; this.touchy = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches
    root.addEventListener('click', e => this.onClick(e)); root.addEventListener('contextmenu', e => this.onCtx(e))
    root.addEventListener('keydown', e => this.onKey(e)); root.addEventListener('pointerdown', e => this.onDown(e))
    root.addEventListener('touchmove', e => { if (this.drag) e.preventDefault() }, { passive: false })
    root.addEventListener('dragstart', e => e.preventDefault())
    if (typeof ResizeObserver === 'function') { this.ro = new ResizeObserver(() => this.sizeClass()); this.ro.observe(root) }
    this.render(); this.refresh()
  }
  detach(root) {
    if (this.root !== root) return
    this.closeAll(true); if (this.ro) this.ro.disconnect(); this.parkDots(); this.root = null; this.holder = null
  }
  sizeClass() { if (!this.root) return; this.root.classList.toggle('wide', this.root.offsetWidth >= 320) }
  setVisible(v) { const was = this.visible; this.visible = !!v; if (this.visible && !was) this.refresh() }
  setFocused(id) { if (this.focusedId === id) return; this.focusedId = id; if (!this.drag) this.render() }
  busy() { return !!(this.drag || this.pop || this.menuEl || this.pick || this.writes > 0) }
  flush() { if (!this.busy() && this.pending) { const p = this.pending; this.pending = null; if (p.gen === this.gen) this.applyState(p.d) } }
  // ---------------------------------------------------------------- data
  // Every request is made for an action (``act`` = the scope generation captured when the action was created). It is not
  // sent if the scope has moved, and its result is dropped (Stale) if the scope moves while it is in flight.
  call(act, path, opts) {
    if (!this.alive(act)) return Promise.reject(new Stale())
    return Promise.resolve(this.ctx.rest(path, opts)).then(r => { if (!this.alive(act)) throw new Stale(); return r }, e => { throw this.alive(act) ? e : new Stale() })
  }
  send(method, path, body, act) {
    if (!this.alive(act)) return Promise.reject(new Stale())
    return this.call(act, path, { method, body: Object.assign({}, body, { rev: this.rev }) }).then(r => { if (r && r.rev != null) this.rev = Math.max(this.rev, r.rev); return r })
  }
  enqueue(act, fn) {
    this.writes++
    const p = this.q.then(() => { if (!this.alive(act)) throw new Stale(); return fn() })
    this.q = p.catch(() => { /* keep the queue alive */ })
    return p.finally(() => { if (act === this.gen) { this.writes--; this.flush() } })
  }
  // Resolves true once a snapshot read AFTER this call was applied, false when the read failed or the scope moved. Asked while a
  // read is already in flight, it waits for the follow-up read (the one in flight may predate whatever made the caller ask).
  // ``force`` applies the snapshot even while a prompt, menu or write is open (a conflict must be settled on the server's truth).
  refresh(force) {
    const act = this.act()
    if (this.cyc && this.cyc.gen === act) { const c = this.cyc; c.again = true; if (force) c.againForce = true; return new Promise(res => c.waiters.push(res)) }
    const cyc = this.cyc = { gen: act, waiters: [], again: false, againForce: false, dead: false }
    this.cycleCalls = 0
    const forced = !!force
    return (async () => {
      let ok = false
      try {
        const d = await this.call(act, '/desktop/state')
        if (forced || !this.busy()) { this.applyState(d); ok = true } else this.pending = { d, gen: act }
      } catch (e) { if (!isStale(e) && this.status !== 'ready') { this.status = 'error'; this.err = parseErr(e).detail; this.render() } }
      finally {
        const waiters = cyc.waiters; cyc.waiters = [] // only this cycle's own waiters; another scope's are never touched
        if (!cyc.dead && this.cyc === cyc && act === this.gen) {
          this.cyc = null
          if (cyc.again) { const f = cyc.againForce; this.refresh(f); if (this.cyc && this.cyc !== cyc) this.cyc.waiters.push(...waiters); else waiters.forEach(w => w(false)) } else waiters.forEach(w => w(ok)) // the follow-up read owns the waiters now: a scope change or disposal settles them
        } else waiters.forEach(w => w(false))
      }
      return ok
    })()
  }
  // Summary text, failure and lease markers travel with a generation (``summary_gen``) per card incarnation (``inc``): a
  // snapshot that is older than what this Desktop already knows can never overwrite it.
  // Local pending/backoff/request state belongs to ONE incarnation of a card: a re-added card (new ``inc``) starts clean.
  localSum(n, o) { const same = !!o && o.inc === n.inc; return { _summarizing: same ? o._summarizing : false, _sumBackoff: same ? o._sumBackoff : 0, _sumReq: same ? o._sumReq : null } }
  keepNewerSummary(n, old) {
    if (old && old.inc === n.inc && (old.summary_gen || 0) > (n.summary_gen || 0)) {
      n.summary = old.summary; n.summary_gen = old.summary_gen; n.summary_failed = old.summary_failed; n.summarizing = old.summarizing; n.summary_stale = old.summary_stale
    }
    return n
  }
  applyState(d) {
    if (d.rev < this.rev) return
    const keep = new Map(this.items.map(i => [i.id, i]))
    const prevRet = this.seenReturned
    const newItems = (d.items || []).map(i => { const o = keep.get(i.id); return Object.assign(this.keepNewerSummary(i, o), this.localSum(i, o)) })
    const retNow = new Set(newItems.filter(i => i.status === 'now' && i.returned_at != null).map(i => i.id))
    const fresh = prevRet ? [...retNow].filter(id => !prevRet.has(id)) : []
    this.seenReturned = retNow
    this.summ = d.summarizer || null; this.today = d.today || null; this.sessionsOk = d.sessions_ok !== false
    const changed = JSON.stringify(newItems) !== JSON.stringify(this.items) || this.status !== 'ready' || this._sumKey !== JSON.stringify([this.summ, this.today, this.sessionsOk])
    this._sumKey = JSON.stringify([this.summ, this.today, this.sessionsOk])
    this.items = newItems; this.rev = Math.max(this.rev, d.rev); this.status = 'ready'; this.err = ''
    if (changed) { this.emit(); this.render() }
    if (this.visible || this.root) this.autoSummaries()
    if (fresh.length) {
      const msg = fresh.length === 1 ? '1 chat came back from Snoozed' : fresh.length + ' chats came back from Snoozed'
      this.ui.open.now = true; this.saveUi(); this.render(); this.flashIds = fresh; this.afterRender()
      this.toast(msg, [{ label: 'Show', fn: () => this.jump('returned') }])
    }
  }
  // ---------------------------------------------------------------- render
  render() {
    const root = this.root; if (!root) return
    if (this.pd || this.drag) { this.dirty = true; return } // never rebuild the DOM under a pointer that is holding or dragging a card
    root.classList.toggle('hf-touchy', this.touchy); this.sizeClass(); root.dataset.hfGen = String(this.gen)
    for (let el = root, g = 0; el && g < 12; el = el.parentElement, g++) { const b = getComputedStyle(el).backgroundColor; if (b && !/^(rgba\(0, 0, 0, 0\)|transparent)$/.test(b)) { root.style.setProperty('--hf-bg', b); break } }
    const sc = root.querySelector('.hf-scroll'), top = sc ? sc.scrollTop : 0
    this.parkDots() // the live dots go back to React's holder BEFORE the pane is rewritten, so a wipe can never take one with it
    this._ids = []
    const act = document.activeElement, key = act && root.contains(act) ? this.focusKey(act) : null
    const now = Date.now(), n = this.items.length
    let body
    if (this.status === 'loading') body = '<div role="status" aria-label="Loading Focus">' + [1, 2, 3].map(() => '<div class="hf-skel"></div>').join('') + '</div>'
    else if (this.status === 'error') body = `<div class="hf-fail" role="alert"><b>Couldn\u2019t load Focus</b><p>${esc(this.err)}</p><button type="button" class="hf-btn" data-retry>Retry</button></div>`
    else if (!n && !this.pop) body = '<div class="hf-first"><b>Keep active conversations in one place.</b><p>Pick the chats you are juggling and sort them into Now, Waiting, Snoozed and Backlog.</p><button type="button" class="hf-btn pri" data-pick>Choose a session</button></div>'
    else body = '<div>' + ST.map(s => this.sectionHTML(s, now)).join('') + '</div>'
    root.innerHTML = `<div class="hf-head"><span class="hf-h">Focus</span><span class="hf-n" aria-label="${this.status === 'ready' ? n + ' in Focus' : 'count unavailable'}">${this.status === 'ready' ? n : '\u2013'}</span><span class="hf-sp"></span>` +
      `<button type="button" class="hf-icon" data-pick aria-label="Add a chat to Focus" title="Add a chat to Focus" aria-haspopup="dialog">${ic('plus')}</button></div>` + this.notesHTML() +
      `<div class="hf-scroll" data-scroll role="region" aria-label="Focus">${body}</div><div class="hf-foot"><span>${this.status === 'ready' ? n + ' in Focus' : ''}</span></div>`
    const sc2 = root.querySelector('.hf-scroll'); if (sc2) sc2.scrollTop = top
    this.setDotIds(this._ids); this._ids = null; this.adoptDots()
    if (key) { const el = this.byFocusKey(key); if (el) el.focus({ preventScroll: true }) }
    this.afterRender()
  }
  // Said once, up in the header area (never on every card).
  notesHTML() {
    if (this.status !== 'ready') return ''
    let h = ''
    if (this.summ && !this.summ.enabled && this.summ.state === 'unverifiable') h += '<div class="hf-note" data-note="summaries" data-state="unverifiable" title="Nothing from your chats is sent to a model. Summaries stay off until the provider in hermes-focus/settings.json is one concrete provider that Hermes confirms (not auto, main, moa or a custom: shorthand). See the README.">Summaries off: provider can\u2019t be verified</div>'
    else if (this.summ && !this.summ.enabled) h += '<div class="hf-note" data-note="summaries" title="Nothing from your chats is sent to a model. To turn summaries on, set &quot;summaries&quot; to &quot;on&quot; and name one provider and model in hermes-focus/settings.json (see the README).">Summaries off \u00b7 Turn on in settings</div>'
    if (!this.sessionsOk) h += '<div class="hf-note" data-note="history" role="status">Chat history is unavailable right now. Your cards are kept.</div>'
    return h
  }
  focusKey(el) {
    const c = el.closest('.hf-card'); if (c && !c.classList.contains('ghost')) return (el.matches('[data-more]') ? 'more:' : 'card:') + c.dataset.id
    const t = el.closest('[data-toggle]'); if (t) return 'toggle:' + t.dataset.toggle
    if (el.matches('[data-pick]')) return 'pick'
    return null
  }
  byFocusKey(k) {
    const r = this.root; const [kind, id] = [k.split(':')[0], k.slice(k.indexOf(':') + 1)]
    const q = s => { try { return r.querySelector(s) } catch (_) { return null } }
    if (kind === 'card') return q(`.hf-card[data-id="${CSS.escape(id)}"]:not(.ghost)`)
    if (kind === 'more') return q(`.hf-card[data-id="${CSS.escape(id)}"] [data-more]`)
    if (kind === 'toggle') return q(`[data-toggle="${id}"]`)
    if (kind === 'pick') return q('.hf-head [data-pick]')
    return null
  }
  sectionHTML(s, now) {
    const open = this.ui.open[s] || (this.peek && this.peek.sec === s)
    const chip = s === 'now' ? this.retChip() : s === 'backlog' ? this.revChip() : ''
    const L = this.list(s), cnt = L.length
    let h = `<div class="hf-sec${open ? '' : ' closed'}" data-drop="${s}" data-sec="${s}"><div class="hf-sech"><button type="button" class="hf-tgl" data-toggle="${s}" aria-expanded="${!!open}" aria-label="${LABEL[s]}, ${cnt}">${ic('caret', 'hf-car')}${ic(s, 'hf-gl')}<span>${LABEL[s]}</span><span class="hf-cnt">${cnt}</span></button>${chip}</div>`
    if (open) {
      const g = this.ghost && this.ghost.dest === s ? this.ghostHTML(now) : ''
      const src = this.pop && this.pop.mode === 'move' ? this.pop.id : null
      h += `<div class="hf-secb" role="list" data-list="${s}" aria-label="${LABEL[s]}">${s === 'snoozed' && (cnt || g) ? '<div class="hf-sortcap">Soonest return first</div>' : ''}${g}` +
        L.map(i => { const slot = HAS_DOT && i.exists; if (slot && this._ids) this._ids.push(i.id); return cardHTML(i, { now, today: this.todayStr(), sumOn: this.sumOn(), cur: this.isCur(i), cls: src === i.id ? 'is-src' : '', slot, dot: slot ? this.dotText(i.id) : '' }) }).join('') +
        (!cnt && !g ? `<div class="hf-empty">${EMPTY[s]}</div>` : '') + '</div>'
    }
    return h + '</div>'
  }
  isCur(i) { const f = this.focusedId; return !!f && (i.id === f || (i.lineage && i.lineage.includes(f))) }
  ghostHTML(now) {
    const it = this.by(this.ghost.id) || this.ghost.item, d = this.ghost.dest; if (!it) return ''
    const txt = { now: '', waiting: '<span class="k">Waiting on \u00b7</span> <span data-gl>\u2026</span>', snoozed: 'Until <span data-gl>\u2026</span>', backlog: '<span data-gl>\u2026</span>' }[d]
    return `<div class="hf-card ghost" data-ghost aria-hidden="true"><span class="${LEAD} hf-lead"></span><div class="hf-body"><div class="hf-top"><span class="hf-ct">${esc(it.title)}</span><span class="hf-tail"><span class="hf-age">${age(it.last_activity, now)}</span></span></div>${this.sumOn() ? `<div class="hf-sum">${esc((it.summary && it.summary.text) || '')}</div>` : ''}<div class="hf-st">${ic(d)}<span>${txt}</span></div></div></div>`
  }
  retChip() { const n = this.nRet(); return n ? `<button type="button" class="hf-chip" data-jump="returned" aria-label="${n} returned. Show">${ic('ret')}${n} returned</button>` : '' }
  revChip() { const n = this.nRev(); return n ? `<button type="button" class="hf-chip" data-jump="review">${n} to review</button>` : '' }
  afterRender() {
    if (this.flashIds && this.flashIds.length && this.root) {
      const ids = this.flashIds; this.flashIds = null; let first = null
      ids.forEach(id => this.root.querySelectorAll(`.hf-card[data-id="${CSS.escape(id)}"]`).forEach(c => { c.classList.remove('pulse'); void c.offsetWidth; c.classList.add('pulse'); first = first || c }))
      if (first) this.reveal(first)
    }
    if (this.pendingFocus && this.root) { const sel = this.pendingFocus; this.pendingFocus = null; const el = this.root.querySelector(sel); if (el) el.focus({ preventScroll: true }) }
  }
  reveal(card) {
    const c = card.closest('.hf-scroll'); if (!c) return
    const cr = c.getBoundingClientRect(), r = card.getBoundingClientRect()
    if (r.top < cr.top + 30 || r.bottom > cr.bottom - 10) c.scrollTop += (r.top - cr.top) - 40
  }
  // ---------------------------------------------------------------- status dots (slot adoption)
  // A plugin cannot render React into the pane's HTML string (no react-dom, no portal), so the pane component (FocusPane) renders ONE real
  // SDK <SessionStatusDot> per visible card into a hidden holder, each inside two stable wrappers (box > dw), keyed by the stored session id.
  // After every render the engine moves each dot wrapper (dw) into its card's lead slot, and before the next rewrite of the pane it moves it
  // back into its box. React only ever inserts, removes or reorders BOXES, and boxes never leave the holder, so React never meets a node that
  // has moved; the dot inside keeps subscribing to the host's stores and repaints in place, with no engine work.
  // The ids the holder should hold: the stored ids of the cards drawn now (open sections, chat still exists). A scope change starts a new
  // generation, so every dot is rebuilt for the new scope.
  setDotIds(ids) {
    const key = this.gen + '\u0002' + ids.join('\u0001')
    if (key !== this.dotKey) { this.dotKey = key; this.dotSubs.forEach(f => { try { f() } catch (_) { /* ignore */ } }) }
  }
  subDots = fn => { this.dotSubs.add(fn); return () => this.dotSubs.delete(fn) }
  getDotKey = () => this.dotKey
  boxes() { const m = new Map(); if (this.holder) for (const b of Array.from(this.holder.children)) { const id = b.getAttribute('data-hf-dotbox'); if (id != null) m.set(id, b) } return m }
  // the dot wrapper for a stored id: wherever it is now (in a card, or parked in its box)
  midOf(id) { const m = this.moved.get(id); if (m) return m.mid; const b = this.boxes().get(id); return b ? b.firstElementChild : null }
  // the state sentence the dot itself carries, in the Desktop's own words (its label, or its tooltip for a draft); '' for an idle dot
  dotText(id) {
    const m = this.midOf(id); if (!m) return ''
    const e = m.querySelector('[aria-label]') || m.querySelector('[title]')
    return e ? String(e.getAttribute('aria-label') || e.getAttribute('title') || '').trim() : ''
  }
  // Moves every dot that sits in a card back into its box.
  parkDots() {
    for (const m of this.moved.values()) { try { m.box.appendChild(m.mid) } catch (_) { /* gone with its box */ } }
    this.moved.clear()
  }
  // Puts each dot into the empty lead slot of its card. Safe to run any number of times (after a render, and after React commits dots).
  adoptDots() {
    const root = this.root, holder = this.holder; if (this.dead || !root || !holder) return
    const boxes = this.boxes()
    for (const [id, m] of Array.from(this.moved)) { if (boxes.get(id) !== m.box) { try { m.mid.remove() } catch (_) { /* gone */ } this.moved.delete(id) } } // React dropped (or rebuilt) the box: the dot in the card goes too
    if (!this.dmo && typeof MutationObserver === 'function') this.dmo = new MutationObserver(recs => this.onDotMut(recs))
    root.querySelectorAll('[data-hf-slot]').forEach(slot => {
      if (slot.closest('.ghost')) return
      const id = slot.getAttribute('data-hf-slot'), box = boxes.get(id); if (!box) return
      const mid = this.moved.has(id) ? this.moved.get(id).mid : box.firstElementChild; if (!mid) return
      if (mid.parentNode !== slot) slot.appendChild(mid)
      this.moved.set(id, { mid, box })
      if (this.dmo) this.dmo.observe(mid, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-label', 'title'] })
      this.paintDot(id)
    })
    for (const [id, m] of Array.from(this.moved)) { if (!root.contains(m.mid)) { try { m.box.appendChild(m.mid) } catch (_) { /* gone */ } this.moved.delete(id) } } // a dot whose slot no longer exists goes home
  }
  onDotMut(recs) {
    if (this.dead) return
    const ids = new Set()
    for (const r of recs) { const n = r.target.nodeType === 1 ? r.target : r.target.parentElement, w = n && n.closest ? n.closest('[data-hf-dotw]') : null; if (w) ids.add(w.getAttribute('data-hf-dotw')) }
    ids.forEach(id => this.paintDot(id))
  }
  // The card's own spoken label and tooltip carry the state sentence (the dot is decorative to the card's own reading); updated in place, the card is not redrawn.
  paintDot(id) {
    const root = this.root, it = this.by(id); if (!root || !it) return
    const card = Array.from(root.querySelectorAll('.hf-card[data-id]')).find(c => c.dataset.id === id && !c.classList.contains('ghost')); if (!card) return
    const dot = this.dotText(id), now = Date.now(), today = this.todayStr()
    const lab = cardLabel(it, now, today, dot), tip = cardTip(it, now, today, { sumOn: this.sumOn(), dot })
    if (card.getAttribute('aria-label') !== lab) card.setAttribute('aria-label', lab)
    if (card.getAttribute('title') !== tip) card.setAttribute('title', tip)
  }
  // ---------------------------------------------------------------- toast
  // The app's own notification surface (host.notify supports an action button). Falls back to a small local toast on
  // an older Desktop. One id, so a new message replaces the previous one (and its Undo).
  // Plain text only: ``msg`` and button labels are shown literally (textContent / the host's text), never parsed as markup.
  // Button callbacks are bound to the scope they were created in and do nothing after it changes.
  toast(msg, actions, ms) {
    const text = String(msg == null ? '' : msg), gen = this.act()
    const acts = (actions || []).map(a => ({ label: a.label, fn: () => { if (this.alive(gen)) a.fn() } }))
    this.say(text)
    if (typeof host.notify === 'function') {
      try {
        const n = { id: ID + ':toast', kind: 'info', message: text, durationMs: ms || 7000 }
        if (acts[0]) n.action = { label: acts[0].label, onClick: acts[0].fn }
        if (acts[1]) n.secondaryAction = { label: acts[1].label, onClick: acts[1].fn }
        host.notify(n); return
      } catch (_) { /* fall through to the local toast */ }
    }
    this.clearToast()
    const t = document.createElement('div'); t.className = 'hf-toast hf-layer'; t.setAttribute('role', 'status')
    const sp = document.createElement('span'); sp.textContent = text; t.appendChild(sp)
    acts.forEach(a => { const b = document.createElement('button'); b.type = 'button'; b.textContent = a.label; b.addEventListener('click', () => { this.clearToast(); a.fn() }); t.appendChild(b) })
    const pr = this.root ? this.root.getBoundingClientRect() : null
    if (pr && pr.width > 0) { t.style.left = Math.max(8, pr.left + 8) + 'px'; t.style.width = Math.max(220, pr.width - 16) + 'px'; t.style.bottom = Math.max(8, window.innerHeight - pr.bottom + 34) + 'px' }
    else { t.style.left = '12px'; t.style.bottom = '44px'; t.style.maxWidth = 'min(420px,calc(100vw - 24px))' }
    document.body.appendChild(t); this.toastEl = t
    this.toastT = setTimeout(() => this.clearToast(), ms || 7000)
  }
  clearToast() { if (this.toastEl) { this.toastEl.remove(); this.toastEl = null } clearTimeout(this.toastT) }
  short(t) { return t.length > 44 ? t.slice(0, 43) + '\u2026' : t }
  // ---------------------------------------------------------------- events
  onClick(e) {
    if (this.justDragged || !this.evOk()) return
    const t = e.target
    const gen = t.closest('[data-gen]'); if (gen) { e.stopPropagation(); this.summarize(gen.dataset.gen, { force: false }); return }
    const rm = t.closest('[data-rm]'); if (rm) { e.stopPropagation(); this.markDone(rm.dataset.rm); return }
    if (t.closest('[data-retry]')) { this.status = 'loading'; this.render(); this.refresh(); return }
    const pk = t.closest('[data-pick]'); if (pk) { this.openPicker(pk); return }
    const more = t.closest('[data-more]'); if (more) { e.stopPropagation(); const c = more.closest('.hf-card'); this.openMenu(c.dataset.id, more.getBoundingClientRect(), more); return }
    const tg = t.closest('[data-toggle]'); if (tg) { const s = tg.dataset.toggle; this.ui.open[s] = !this.ui.open[s]; this.saveUi(); this.render(); return }
    const jp = t.closest('[data-jump]'); if (jp) { this.jump(jp.dataset.jump); return }
    const card = t.closest('.hf-card'); if (card && !card.classList.contains('ghost')) this.openChat(card.dataset.id)
  }
  onCtx(e) {
    if (this.pd || this.drag) { e.preventDefault(); return }
    if (!this.evOk()) { e.preventDefault(); return }
    const c = e.target.closest('.hf-card'); if (!c || c.classList.contains('ghost')) return
    e.preventDefault()
    this.openMenu(c.dataset.id, { left: e.clientX, right: e.clientX + 1, top: e.clientY, bottom: e.clientY + 1, width: 1, height: 1 }, c)
  }
  onKey(e) {
    if (!this.evOk()) return
    const t = e.target
    if (t.matches && t.matches('input,textarea,select')) return
    const card = t.closest && t.closest('.hf-card')
    if (card && t === card) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.openChat(card.dataset.id) }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault(); const all = Array.from(this.root.querySelectorAll('.hf-card:not(.ghost)')); const i = all.indexOf(card); const n = all[i + (e.key === 'ArrowDown' ? 1 : -1)]; if (n) { n.focus(); this.reveal(n) }
      } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
        e.preventDefault(); this.openMenu(card.dataset.id, card.getBoundingClientRect(), card)
      }
    }
  }
  // ---------------------------------------------------------------- actions
  openChat(id) {
    const act = this.act(); const it = this.by(id); if (!it) return
    if (!it.exists) { this.toast('That chat no longer exists. Remove it from Focus?', [{ label: 'Remove', fn: () => this.markDone(id) }]); return }
    const seen = it.returned_at
    let opened
    try { opened = Promise.resolve(host.openSession(id, { awaitHydration: true })) } catch (err) { opened = Promise.reject(err) } // a resolved promise without the option only means the route changed, not that the chat loaded
    opened.then(() => { if (seen != null && this.alive(act)) this.dismissReturn(id, seen, true) }) // the marker is cleared only once the chat really opened
      .catch(err => { if (this.alive(act)) this.toast('Couldn\u2019t open that chat: ' + parseErr(err).detail) })
  }
  // Clears the 'snooze ended' marker the user saw. Conditional on that exact marker, so a late acknowledgement can never
  // clear a newer one; on a mismatch the board is simply reloaded.
  dismissReturn(id, seen, quiet) {
    const it = this.by(id); if (!it || seen == null) return
    const act = this.act()
    it.returned_at = null; this.seenReturned && this.seenReturned.delete(id); this.emit(); this.render()
    this.enqueue(act, () => this.send('POST', `/desktop/items/${enc(id)}/dismiss-return`, { returned_at: seen }, act))
      .catch(e => { if (isStale(e)) return; if (parseErr(e).code === 'changed_since') { this.refresh(); return } if (!quiet) this.toast('Couldn\u2019t dismiss that marker.'); this.refresh() })
  }
  jump(kind) {
    const t = this.todayStr()
    const ids = kind === 'returned' ? this.items.filter(i => i.status === 'now' && i.returned_at != null).map(i => i.id) : this.items.filter(i => i.status === 'backlog' && i.review_day && i.review_day <= t).map(i => i.id)
    if (!ids.length) return
    this.ui.open[kind === 'returned' ? 'now' : 'backlog'] = true; this.saveUi(); this.flashIds = ids; this.render()
    this.say(kind === 'returned' ? ids.length + ' returned' : ids.length + ' to review')
  }
  // Summaries (only when the user turned them on; see the README). Manual (Retry, the menu) or automatic: on add, and when a
  // chat has grown by 4+ messages since its summary. At most 2 automatic calls per poll cycle; the server also refuses a
  // second call for the same chat, and its own cooldown (not a flag kept here) decides when an automatic retry is allowed.
  autoSummaries(only) {
    if (this.status !== 'ready' || !this.sumOn()) return
    const now = Date.now()
    for (const s of ST) for (const it of this.list(s)) {
      if ((this.cycleCalls || 0) >= 2) return
      if (only && it.id !== only) continue
      if (!it.exists || !it.msg_count || it._summarizing || it.summarizing || it.summary_failed || (it._sumBackoff && now < it._sumBackoff)) continue
      const sm = it.summary
      if (sm && !(it.msg_count - (sm.msg_count || 0) >= 4)) continue
      this.cycleCalls = (this.cycleCalls || 0) + 1
      this.summarize(it.id, { auto: true })
    }
  }
  async summarize(id, o) {
    o = o || {}
    const act = this.act(); const it = this.by(id); if (!it || it._summarizing || !this.sumOn()) return
    const route = this.summ, inc = it.inc, req = {} // this request's identity: only the card incarnation that asked may take its result
    const mine = () => { const cur = this.by(id); return cur && cur.inc === inc && cur._sumReq === req ? cur : null }
    it._summarizing = true; it._sumError = false; it._sumReq = req; this.render()
    try {
      const r = await this.send('POST', `/desktop/items/${enc(id)}/summarize`, { force: !!o.force, auto: !!o.auto }, act)
      const cur = mine()
      if (cur) {
        cur._summarizing = false; cur._sumReq = null
        if (r && r.status === 'superseded') this.refresh() // the card changed under the call: the server's copy decides
        else if (r && r.status === 'pending') cur.summarizing = true // another client is on it; the next poll brings the text
        else if (r && r.summary && (r.summary_gen || 0) >= (cur.summary_gen || 0)) { cur.summary = r.summary; cur.summary_gen = r.summary_gen || cur.summary_gen; cur.summary_failed = false; cur.summarizing = false; cur.summary_stale = false }
      }
    } catch (e) {
      if (isStale(e)) return
      const cur = mine(); const pe = parseErr(e)
      if (!cur) return // the card incarnation or request that asked is gone: its error is about nobody, so it announces and changes nothing
      // A route refusal is a claim about the whole board's summary status. It is authoritative only if no newer snapshot replaced that
      // status since the request began; an obsolete claim is discarded (the request's own cleanup still happens, but nothing is
      // announced, no error or backoff is recorded for the card and the header is left to the newer snapshot).
      if (pe.code === 'summaries_off' || pe.code === 'summaries_unverifiable') {
        if (!this.summ || this.summ !== route) { cur._summarizing = false; cur._sumReq = null; if (this.alive(act)) { this.emit(); this.render() } return }
        this.summ = Object.assign({}, this.summ, { enabled: false, state: pe.code === 'summaries_off' ? 'off' : 'unverifiable' })
      }
      if (cur) { cur._summarizing = false; cur._sumReq = null; cur._sumBackoff = Date.now() + 35000; if (!(cur.summary && cur.summary.text)) cur._sumError = true }
      this.say('Couldn\u2019t summarize. ' + pe.detail)
      this.refresh() // reconcile with what the server recorded (its cooldown decides about automatic retries)
    }
    if (this.alive(act)) { this.emit(); this.render() }
  }
  // ---- moves, with optimistic UI and rollback ----
  fieldsFor(dest, vals) { return dest === 'now' ? {} : dest === 'waiting' ? { note: vals.note } : dest === 'snoozed' ? { until: vals.until } : { note: vals.note || null, review: vals.review || null } }
  localApply(it, dest, vals) {
    it.status = dest; it.returned_at = null; it.moved_at = Date.now()
    it.note = dest === 'waiting' || dest === 'backlog' ? (vals.note || null) : null
    it.until = dest === 'snoozed' ? vals.until : null
    it.review_day = dest === 'backlog' ? (vals.review || null) : null
    it.review_due = !!(it.review_day && it.review_day <= this.todayStr())
    it.can_undo = true
  }
  // One mutation: the originating session, destination, mode and the user's draft travel with it (``c``), so a failure can
  // retry exactly this action, never a different one. Undo is offered only once the server has acknowledged the write, and
  // is bound to the operation token that acknowledgement carries.
  commit(id, dest, vals, mode, gen) {
    const act = gen != null ? gen : this.act()
    if (!this.alive(act)) return
    const edit = mode === 'edit', add = mode === 'add'
    let it = this.by(id); const sess = this.pop && this.pop.sess
    const before = it ? clone(it) : null
    this.closePrompt(true)
    if (add) { it = Object.assign({ id, exists: true, summary: null, added_at: Date.now(), msg_count: 0, lineage: [id] }, sess || {}); this.items.push(it) }
    this.localApply(it, dest, vals)
    this.ui.open[dest] = true; this.saveUi(); this.peek = null; this.ghost = null
    this.flashIds = [id]; this.pendingFocus = `.hf-card[data-id="${CSS.escape(id)}"]:not(.ghost)`; this.emit(); this.render()
    const title = it.title, name = LABEL[dest]
    const say = add ? 'Added to ' + name : edit ? 'Saved' : 'Moved to ' + name
    this.say(say + ' \u00b7 ' + title)
    const c = { id, dest, vals, mode, before, title, sess: sess || null, act }
    const body = Object.assign({ status: dest }, this.fieldsFor(dest, vals))
    this.enqueue(act, () => add ? this.send('POST', '/desktop/items', Object.assign({ id }, body), act) : this.send('PATCH', `/desktop/items/${enc(id)}`, body, act))
      .then(r => {
        if (!this.alive(act)) return
        if (r && r.item) {
          if (r.item.id !== id) { this.items = this.items.filter(x => x.id !== id) } // the server filed it under its lineage root
          this.merge(r.item); if (add) this.autoSummaries(r.item.id)
        }
        const op = r && r.op, newId = (r && r.item && r.item.id) || id
        this.toast(`${say} \u00b7 ${this.short(title)}`, op ? [{ label: 'Undo', fn: () => this.undo(newId, op, add) }] : [])
      })
      .catch(e => this.failed(e, c))
  }
  merge(item) {
    const i = this.items.findIndex(x => x.id === item.id); const old = i >= 0 ? this.items[i] : null
    const n = Object.assign(this.keepNewerSummary(item, old), this.localSum(item, old))
    if (i >= 0) this.items[i] = n; else this.items.push(n)
    this.emit(); this.render()
  }
  // What the board looks like now matches what the failed action was trying to do?
  applied(c) {
    const it = this.by(c.id); if (!it || it.status !== c.dest) return false
    const v = c.vals || {}
    if (c.dest === 'waiting') return it.note === v.note
    if (c.dest === 'snoozed') return it.until === v.until
    if (c.dest === 'backlog') return (it.note || null) === (v.note || null) && (it.review_day || null) === (v.review || null)
    return true
  }
  // Retry the exact same action against the refreshed board. Prompted destinations reopen their prompt with the draft kept;
  // Now has no prompt, so it is retried straight from the toast.
  offerRetry(c, msg) {
    const it = this.by(c.id)
    const mode = c.mode === 'add' ? (it ? (it.status === c.dest ? 'edit' : 'move') : 'add') : (it && it.status === c.dest ? 'edit' : c.mode)
    if (c.dest === 'now') { this.toast(msg, [{ label: 'Retry', fn: () => this.commit(c.id, 'now', {}, mode === 'edit' ? 'move' : mode) }]); return }
    this.openPrompt(c.id, c.dest, mode, { vals: c.vals, error: msg, sess: mode === 'add' ? c.sess : null })
    this.say(msg)
  }
  failed(e, c) {
    if (isStale(e) || !this.alive(c.act)) return
    const pe = parseErr(e)
    // put the card back exactly where it was
    if (c.before) { const i = this.items.findIndex(x => x.id === c.id); if (i >= 0) this.items[i] = c.before } else this.items = this.items.filter(x => x.id !== c.id)
    this.emit(); this.render(); this.clearToast()
    const definite = pe.status >= 400 && pe.status < 500 && pe.status !== 408 && pe.status !== 429
    if (definite && pe.status === 400 && pe.code !== 'bad_rev') {
      if (c.dest === 'now') { this.toast('Couldn\u2019t save that change: ' + pe.detail); return }
      this.openPrompt(c.id, c.dest, c.mode, { vals: c.vals, error: pe.detail, sess: c.mode === 'add' ? (c.sess || null) : null }); this.say(pe.detail); return
    }
    if (pe.status === 409 && pe.code === 'exists') { this.refresh(true).then(ok => { if (!this.alive(c.act)) return; if (!ok) { this.toast('Couldn\u2019t reload Focus, so that change was not retried. Check the connection and try again.'); return } this.say('That chat is already in Focus.'); const r = this.root ? this.root.querySelector('[data-pick]') : null; this.openMenu(pe.item && pe.item.id || c.id, (r || document.body).getBoundingClientRect(), r, 'move') }); return }
    // Conflict, not found, or an outcome nobody can be sure of (network, 5xx): reload first, then decide from the server's truth.
    this.refresh(true).then(ok => {
      if (!this.alive(c.act)) return
      if (!ok) { this.toast('Couldn\u2019t reload Focus, so that change was not retried. Check the connection and try again.'); return } // never offer a retry built on a board we could not refresh
      if (this.applied(c)) { this.say('Saved'); return }
      const conflict = pe.status === 409 || pe.status === 404
      this.offerRetry(c, conflict ? 'Focus changed somewhere else. Reloaded; check it and save again.' : 'Couldn\u2019t confirm that change. Reloaded; save again if it didn\u2019t go through.')
    })
  }
  moveNow(id) { // Now needs no prompt
    this.act(); const it = this.by(id); if (!it) return
    this.commit(id, 'now', {}, 'move')
  }
  addNow(sess, act) {
    act = act != null ? act : this.act(); if (!this.alive(act) || this.by(sess.id)) return
    this.lastSess = sess; this.pop = { id: sess.id, dest: 'now', mode: 'add', sess, gen: act }
    this.commit(sess.id, 'now', {}, 'add', act)
  }
  undo(id, op, wasAdd) {
    const act = this.act(); this.clearToast()
    const gone = () => this.say('Undone')
    const changed = e => { if (isStale(e)) return; this.toast(parseErr(e).code === 'changed_since' ? 'Changed since you did that, so Undo was skipped.' : 'Couldn\u2019t undo: ' + parseErr(e).detail); this.refresh() }
    if (wasAdd) {
      const keep = this.items.find(i => i.id === id); this.items = this.items.filter(i => i.id !== id); this.emit(); this.render()
      this.enqueue(act, () => this.send('DELETE', `/desktop/items/${enc(id)}`, { op }, act)).then(gone).catch(e => { if (isStale(e)) return; if (keep) { this.items.push(keep); this.emit(); this.render() } changed(e) })
      return
    }
    this.enqueue(act, () => this.send('POST', `/desktop/items/${enc(id)}/undo`, { op }, act)).then(r => { if (r && r.item) { this.merge(r.item); this.flashIds = [r.item.id]; this.render() } this.toast('Undone'); this.say('Undone') }).catch(changed)
  }
  markDone(id) {
    const act = this.act(); const it = this.by(id); if (!it) return
    const first = this.ui.doneHint; this.ui.doneHint = false; this.saveUi()
    const idx = this.items.findIndex(x => x.id === id); const copy = clone(it)
    this.items.splice(idx, 1); this.emit(); this.render(); this.say('Removed from Focus \u00b7 ' + copy.title)
    this.enqueue(act, () => this.send('DELETE', `/desktop/items/${enc(id)}`, {}, act))
      .then(r => { this.toast(`Removed from Focus \u00b7 ${this.short(copy.title)}`, r && r.op ? [{ label: 'Undo', fn: () => this.restore(id, r.op) }] : []) })
      .catch(e => {
        if (isStale(e)) return
        const pe = parseErr(e)
        this.items.splice(Math.min(idx, this.items.length), 0, copy); this.emit(); this.render(); this.clearToast()
        if (pe.status === 404) { this.refresh(); return }
        // reload (the revision it was sent with may be stale, or the outcome unknown), then offer the same removal again
        this.refresh(true).then(ok => { if (!this.alive(act)) return; if (!ok) { this.toast('Couldn\u2019t reload Focus, so that change was not retried. Check the connection and try again.'); return } if (!this.by(id)) { this.say('Removed'); return } this.toast(pe.status === 409 ? 'Focus changed somewhere else. Reloaded.' : 'Couldn\u2019t remove that chat.', [{ label: 'Retry', fn: () => this.markDone(id) }]) })
      })
  }
  restore(id, op) {
    const act = this.act(); this.clearToast()
    this.enqueue(act, () => this.send('POST', `/desktop/items/${enc(id)}/restore`, { op }, act)).then(r => { if (r && r.item) { this.ui.open[r.item.status] = true; this.merge(r.item); this.flashIds = [r.item.id]; this.render() } this.say('Restored'); this.toast('Restored') })
      .catch(e => { if (isStale(e)) return; this.toast(parseErr(e).code === 'changed_since' ? 'Changed since you did that, so Undo was skipped.' : 'Couldn\u2019t restore: ' + parseErr(e).detail); this.refresh() })
  }
  // ---------------------------------------------------------------- menus
  openMenu(id, rect, opener, sub) {
    this.closeMenu(true); this.cancelPrompt(true); this.closePicker(true)
    const it = this.by(id); if (!it) return
    this.menuFor = { id, rect, opener, sub: sub || null, gen: this.act() }; this.buildMenu()
  }
  menuItems() {
    const { id, sub } = this.menuFor, it = this.by(id); const L = []
    const I = (label, icn, fn, o) => L.push(Object.assign({ label, icn, fn }, o || {}))
    if (sub === 'move') {
      L.push({ head: 'Move to\u2026' })
      ST.forEach(s => I(LABEL[s], s, () => this.beginMove(id, s), { disabled: it.status === s, k: it.status === s ? 'current' : '' }))
      L.push({ sep: 1 }); I('Back', 'move', () => { this.menuFor.sub = null; this.buildMenu(true) }, { keep: 1 })
      return L
    }
    if (!it.exists) { I('Mark done', 'check', () => this.markDone(id)); return L }
    I('Open chat', 'chat', () => this.openChat(id))
    I('Move to\u2026', 'move', () => { this.menuFor.sub = 'move'; this.buildMenu(true) }, { keep: 1 })
    if (it.status === 'waiting') I('Edit waiting note', 'pencil', () => this.beginEdit(id))
    if (it.status === 'snoozed') I('Reschedule', 'snoozed', () => this.beginEdit(id))
    if (it.status === 'backlog') I('Edit backlog context', 'pencil', () => this.beginEdit(id))
    if (it.status === 'now' && it.returned_at != null) { const seen = it.returned_at; I('Dismiss return marker', 'ret', () => this.dismissReturn(id, seen)) }
    if (this.sumOn()) I(it.summary && it.summary.text ? 'Refresh summary' : 'Generate summary', 'refresh', () => this.summarize(id, { force: true }))
    L.push({ sep: 1 })
    I('Mark done', 'check', () => this.markDone(id), { hint: this.ui.doneHint ? 'Removes it from Focus. The chat stays in Sessions.' : '' })
    return L
  }
  buildMenu(keepFocus) {
    if (this.menuEl) this.menuEl.remove()
    const m = document.createElement('div'); m.className = 'hf-menu hf-layer'; m.setAttribute('role', 'menu')
    this.menuItems().forEach(x => {
      if (x.sep) { m.appendChild(document.createElement('hr')); return }
      if (x.head) { const h = document.createElement('div'); h.className = 'mh'; h.textContent = x.head; m.appendChild(h); return }
      const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.innerHTML = (x.icn ? ic(x.icn) : '') + '<span>' + esc(x.label) + '</span>' + (x.k ? '<span class="k">' + x.k + '</span>' : '')
      if (x.disabled) b.disabled = true
      const mgen = this.menuFor.gen
      b.addEventListener('click', e => { e.stopPropagation(); if (!this.alive(mgen)) { this.closeMenu(true); return } if (x.keep) { x.fn(); return } this.closeMenu(true); x.fn() })
      m.appendChild(b)
      if (x.hint) { const h = document.createElement('div'); h.className = 'hint'; h.textContent = x.hint; m.appendChild(h) }
    })
    document.body.appendChild(m); this.menuEl = m
    const op = this.menuFor.opener; if (op && op.matches && op.matches('[data-more]')) op.setAttribute('aria-expanded', 'true')
    this.placeAt(m, this.menuFor.rect, 'below')
    const first = m.querySelector('button:not([disabled])'); if (first) first.focus({ preventScroll: true })
    m.addEventListener('keydown', e => {
      const bs = Array.from(m.querySelectorAll('button:not([disabled])')); const i = bs.indexOf(document.activeElement)
      if (e.key === 'ArrowDown') { e.preventDefault(); e.stopPropagation(); bs[(i + 1) % bs.length].focus() }
      else if (e.key === 'ArrowUp') { e.preventDefault(); e.stopPropagation(); bs[(i - 1 + bs.length) % bs.length].focus() }
      else if (e.key === 'Home') { e.preventDefault(); bs[0].focus() } else if (e.key === 'End') { e.preventDefault(); bs[bs.length - 1].focus() }
      else if (e.key === 'Tab') this.closeMenu(true)
      else e.stopPropagation()
    })
  }
  closeMenu(noFocus) {
    if (!this.menuEl) return
    this.menuEl.remove(); this.menuEl = null
    const mf = this.menuFor; this.menuFor = null
    if (mf && mf.opener && mf.opener.removeAttribute && mf.opener.matches && mf.opener.matches('[data-more]')) mf.opener.removeAttribute('aria-expanded')
    if (!noFocus && mf) this.refocusCard(mf.id)
    this.flush()
  }
  refocusCard(id) { this.pendingFocus = `.hf-card[data-id="${CSS.escape(id)}"]:not(.ghost)`; this.afterRender() }
  // fixed placement that never leaves the window: below the anchor, flipped above when it does not fit, nudged in x
  placeAt(el, rect, pref) {
    const W = window.innerWidth, H = window.innerHeight, w = el.offsetWidth, h = el.offsetHeight, m = 8
    let left, top
    if (pref === 'side') {
      left = rect.right + 10; if (left + w > W - m) left = rect.left - w - 10
      if (left < m) left = Math.min(Math.max(m, rect.left), W - w - m)
      top = Math.min(Math.max(m, rect.top - 8), H - h - m)
    } else {
      left = Math.min(Math.max(m, rect.right - w), W - w - m); top = rect.bottom + 4
      if (top + h > H - m) top = Math.max(m, rect.top - h - 4)
      if (top + h > H - m) top = Math.max(m, H - h - m)
    }
    el.style.left = left + 'px'; el.style.top = top + 'px'
  }
  // ---------------------------------------------------------------- prompts
  // ``act`` is the scope generation the user's gesture began in (a drag: its pointer-down); the card is read only after it is
  // confirmed to be still current, so a card of an old scope can never be turned into a prompt of the new one.
  beginMove(id, dest, act) {
    act = act != null ? act : this.act(); if (!this.alive(act)) return
    const it = this.by(id); if (!it) return
    if (dest === 'now') { this.moveNow(id); return }
    if (it.status === dest) { this.beginEdit(id, act); return }
    this.openPrompt(id, dest, 'move', { gen: act })
  }
  beginEdit(id, act) { act = act != null ? act : this.act(); if (!this.alive(act)) return; const it = this.by(id); if (!it) return; this.openPrompt(id, it.status, 'edit', { gen: act }) }
  openPrompt(id, dest, mode, o) {
    o = o || {}
    const gen = o.gen != null ? o.gen : this.act(); if (!this.alive(gen)) return
    this.closePrompt(true); this.closeMenu(true); this.closePicker(true)
    const it = this.by(id) || (o.sess ? Object.assign({ status: null }, o.sess) : null); if (!it) return
    const sc = this.root ? this.root.querySelector('.hf-scroll') : null
    this.pop = { id, dest, mode, gen, scroll: sc ? sc.scrollTop : 0, openBefore: clone(this.ui.open), sess: o.sess || null, anchor: o.anchor || null, err: o.error || '', vals: o.vals || null }
    if (mode === 'move' && this.root) { this.ghost = { dest, id, item: it }; this.peek = { sec: dest } }
    this.render()
    const now = Date.now()
    let val = '', rv = '', fixedTs = null
    if (o.vals) { if (dest === 'waiting') val = o.vals.note || ''; else if (dest === 'backlog') { val = o.vals.note || ''; rv = o.vals.reviewText || '' } else if (dest === 'snoozed') { val = o.vals.dateText || ''; fixedTs = o.vals.until || null } }
    else if (mode === 'edit') { if (dest === 'waiting' || dest === 'backlog') val = it.note || ''; rv = it.review_day ? dayText(it.review_day) : '' }
    this.pop.origReview = mode === 'edit' && it.review_day ? { text: dayText(it.review_day), day: it.review_day } : null
    const detail = this.sumOn() && it.summary && it.summary.text ? it.summary.text : ''
    const html = popHTML(dest, { mode, forTitle: it.title, detail, value: val, review: rv, showReview: dest === 'backlog' && (!!rv || (mode === 'edit' && !!it.review_day) || !!(o.vals && o.vals.review)), now, err: o.error, fixedTs })
    const w = document.createElement('div'); w.innerHTML = html; const p = w.firstChild; p.classList.add('hf-layer')
    document.body.appendChild(p); this.popEl = p; this.pop.fixedTs = fixedTs
    this.clearToast()
    if (mode === 'move') { const g = this.root && this.root.querySelector('[data-ghost]'); if (g) this.reveal(g) }
    this.placePop(p)
    this.wirePrompt(p, it)
    const f = p.querySelector('input'); if (f) f.focus({ preventScroll: true })
  }
  placePop(p) {
    let a = this.pop.anchor
    if (!a) { const el = this.root && (this.root.querySelector('[data-ghost]') || this.root.querySelector(`.hf-card[data-id="${CSS.escape(this.pop.id)}"]`) || this.root.querySelector(`[data-sec="${this.pop.dest}"]`)); a = el ? el.getBoundingClientRect() : { left: window.innerWidth / 2 - 146, right: window.innerWidth / 2 + 146, top: 90, bottom: 90, width: 292, height: 0 } }
    this.placeAt(p, a, this.root ? 'side' : 'below')
  }
  wirePrompt(p, it) {
    const pop = this.pop, dest = pop.dest, mode = pop.mode, id = it.id
    const live = () => this.pop === pop && this.popEl === p && this.alive(pop.gen) // this very prompt, still open, in the scope it was opened in
    const ok = p.querySelector('[data-pc=ok]'), hlp = p.querySelector('[data-hlp]'), baseMsg = hlp.textContent
    const orig = this.pop.origReview
    // an untouched, pre-filled review day is kept exactly as saved (even if it has since passed); typed text is parsed as a day
    const reviewOf = rt => orig && rt === orig.text ? { day: orig.day } : parseDay(rt, Date.now())
    let chosen = this.pop.fixedTs || null, userTouched = false
    const showErr = !!this.pop.err
    const setGhost = t => { const g = document.querySelector('[data-ghost] [data-gl]'); if (g) g.textContent = t || '\u2026' }
    const state = () => {
      const now = Date.now(); let valid = false
      if (dest === 'waiting') { const v = p.querySelector('[data-f=note]').value.trim(); valid = !!v; setGhost(v); if (userTouched || !showErr) { hlp.className = 'hf-hlp'; hlp.textContent = valid ? 'Shown on the card as \u201cWaiting on \u00b7 \u2026\u201d' : 'Required. One short line, shown on the card.' } }
      else if (dest === 'snoozed') {
        const v = p.querySelector('[data-f=date]').value
        if (!v.trim()) { if (chosen && !userTouched) { valid = true; hlp.className = 'hf-hlp err'; setGhost(fmtW(chosen, now)) } else { chosen = null; valid = false; if (userTouched || !showErr) { hlp.className = 'hf-hlp'; hlp.textContent = 'Required. Pick a preset or type a date.' } setGhost('') } }
        else { const r = parseDate(v, now); if (r && r.ts) { valid = true; chosen = r.ts; hlp.className = 'hf-hlp ok'; hlp.textContent = '\u2192 ' + fmtW(r.ts, now) + tzSuffix(r.ts); setGhost(fmtW(r.ts, now)) } else { valid = false; chosen = null; hlp.className = 'hf-hlp err'; hlp.textContent = (r && r.err) || ''; setGhost('') } }
      } else {
        const n = p.querySelector('[data-f=note]').value.trim(); const rvEl = p.querySelector('[data-f=review]'); const rt = rvEl ? rvEl.value.trim() : ''
        let rok = true, msg = 'A note or a review date is enough. Not both.'; hlp.className = 'hf-hlp'
        if (rt) { const r = reviewOf(rt); if (r && r.day) { hlp.className = 'hf-hlp ok'; msg = 'Review day \u2192 ' + fmtDay(r.day, localToday(now)) + (r.day === localToday(now) ? ' (today)' : '') } else { rok = false; hlp.className = 'hf-hlp err'; msg = (r && r.err) || '' } }
        valid = rok && (!!n || !!rt); setGhost(n || (rt ? 'Review ' + rt : '')); if (userTouched || !showErr || rt) hlp.textContent = msg
      }
      ok.disabled = !valid; return valid
    }
    const doCommit = () => {
      if (!live() || !state()) return
      const now = Date.now()
      const gen = pop.gen
      if (dest === 'waiting') { const v = p.querySelector('[data-f=note]').value.trim(); this.commit(id, 'waiting', { note: v }, mode, gen) }
      else if (dest === 'snoozed') { const dt = p.querySelector('[data-f=date]').value; this.commit(id, 'snoozed', { until: chosen, dateText: dt }, mode, gen) }
      else {
        const n = p.querySelector('[data-f=note]').value.trim(); const rvEl = p.querySelector('[data-f=review]'); let rev = null, rt = ''
        if (rvEl && rvEl.value.trim()) { rt = rvEl.value.trim(); const r = reviewOf(rt); rev = r && r.day ? r.day : null }
        this.commit(id, 'backlog', { note: n, review: rev, reviewText: rt }, mode, pop.gen)
      }
    }
    p.addEventListener('input', () => { if (!live()) return; userTouched = true; state() })
    p.addEventListener('click', e => {
      const b = e.target.closest('button'); if (!b || !live()) return
      if (b.dataset.pc === 'cancel') this.cancelPrompt()
      else if (b.dataset.pc === 'ok') doCommit()
      else if (b.dataset.preset) { this.commit(id, 'snoozed', { until: +b.dataset.preset, dateText: '' }, mode, pop.gen) }
      else if (b.dataset.addrev !== undefined) {
        const inp = document.createElement('input'); inp.className = 'hf-inp'; inp.dataset.f = 'review'; inp.style.marginTop = '7px'; inp.placeholder = 'Review day: dec 15 \u00b7 next fri'; inp.setAttribute('aria-label', 'Review date'); inp.autocomplete = 'off'
        b.replaceWith(inp); inp.focus(); userTouched = true; state(); this.placePop(p)
      }
    })
    p.addEventListener('keydown', e => {
      e.stopPropagation(); if (!live()) return
      if (e.key === 'Escape') { e.preventDefault(); this.cancelPrompt() }
      else if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); doCommit() }
      else if (e.key === 'Tab') { const f = Array.from(p.querySelectorAll('button:not([disabled]),input')); if (!f.length) return; const i = f.indexOf(document.activeElement); if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus() } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus() } }
    })
    state(); if (showErr) { hlp.className = 'hf-hlp err'; hlp.textContent = this.pop.err }
  }
  cancelPrompt(silent) {
    if (!this.pop) return
    const id = this.pop.id, sc = this.pop.scroll, ob = this.pop.openBefore, mode = this.pop.mode
    this.closePrompt(false)
    if (silent) return
    if (ob) this.ui.open = ob
    const s = this.root && this.root.querySelector('.hf-scroll'); this.pendingFocus = `.hf-card[data-id="${CSS.escape(id)}"]:not(.ghost)`
    this.render(); if (s || this.root) { const s2 = this.root && this.root.querySelector('.hf-scroll'); if (s2) s2.scrollTop = sc }
    this.say('Cancelled. Nothing changed.')
    this.flush()
  }
  closePrompt(silent) {
    if (this.popEl) { this.popEl.remove(); this.popEl = null }
    if (this.pop) { this.pop = null; this.ghost = null; this.peek = null }
    if (!silent) { /* callers re-render */ }
  }
  // ---------------------------------------------------------------- session picker (the + button)
  openPicker(btn) {
    if (this.pick) { this.closePicker(); return }
    this.closeMenu(true); this.cancelPrompt(true)
    const p = document.createElement('div'); p.className = 'hf-pop hf-pick hf-layer'; p.setAttribute('role', 'dialog'); p.setAttribute('aria-label', 'Add a chat to Focus')
    p.innerHTML = '<h6>Add a chat to Focus</h6><div class="for" style="margin-bottom:8px">Recent chats. Nothing is added until you choose.</div>' +
      '<input class="hf-inp" type="search" data-q placeholder="Search chats" aria-label="Search chats" autocomplete="off">' +
      '<div class="hf-dest" role="group" aria-label="Add to">' + ST.map(s => `<button type="button" data-dest="${s}" aria-pressed="${s === 'now'}">${LABEL[s]}</button>`).join('') + '</div>' +
      '<div class="hf-list" role="listbox" aria-label="Recent chats"></div>'
    document.body.appendChild(p)
    const rect = btn.getBoundingClientRect()
    const pk = this.pick = { el: p, dest: 'now', rows: [], sel: 0, btn, rect, seq: 0, act: this.act(), t: null, closed: false }
    const live = () => this.pick === pk && !pk.closed && this.alive(pk.act) // this picker, still open, in the scope it was opened in
    this.placeAt(p, rect, 'below')
    const input = p.querySelector('[data-q]'); input.focus()
    const load = async () => {
      pk.t = null; if (!live()) return
      const seq = ++pk.seq, q = input.value.trim()
      const list = p.querySelector('.hf-list'); if (!pk.rows.length) list.innerHTML = '<div class="none">Loading\u2026</div>'
      try {
        const r = await this.call(pk.act, '/desktop/sessions?limit=40' + (q ? '&q=' + enc(q) : ''))
        if (!live() || seq !== pk.seq) return
        pk.rows = r.sessions || []; pk.sel = 0; this.drawPickRows()
      } catch (e) { if (isStale(e) || !live()) return; if (seq === pk.seq) list.innerHTML = '<div class="none">Couldn\u2019t load chats. ' + esc(parseErr(e).detail) + '</div>' }
      if (live()) this.placeAt(p, rect, 'below')
    }
    input.addEventListener('input', () => { if (!live()) return; clearTimeout(pk.t); pk.t = setTimeout(load, 160) })
    p.addEventListener('click', e => {
      if (!live()) return
      const d = e.target.closest('[data-dest]'); if (d) { pk.dest = d.dataset.dest; p.querySelectorAll('[data-dest]').forEach(b => b.setAttribute('aria-pressed', String(b === d))); input.focus(); return }
      const row = e.target.closest('[data-sid]'); if (row) this.choose(+row.dataset.i)
    })
    p.addEventListener('keydown', e => {
      e.stopPropagation(); if (!live()) return
      if (e.key === 'Escape') { e.preventDefault(); this.closePicker() }
      else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); const n = pk.rows.length; if (n) { pk.sel = (pk.sel + (e.key === 'ArrowDown' ? 1 : -1) + n) % n; this.drawPickRows(true) } }
      else if (e.key === 'Enter' && e.target.matches('[data-q]')) { e.preventDefault(); this.choose(pk.sel) }
    })
    load()
  }
  drawPickRows(scroll) {
    const pk = this.pick; if (!pk) return
    const list = pk.el.querySelector('.hf-list'), now = Date.now()
    if (!pk.rows.length) { list.innerHTML = '<div class="none">No matching chats.</div>'; return }
    list.innerHTML = pk.rows.map((r, i) => `<button type="button" class="hf-row" role="option" data-sid="${esc(r.id)}" data-i="${i}" aria-selected="${i === pk.sel}"><span class="t">${esc(r.title)}</span><span class="m">${age(r.last_activity, now)}</span>${r.in_focus ? `<span class="s">In Focus \u00b7 ${esc(LABEL[r.status] || r.status)}</span>` : ''}</button>`).join('')
    if (scroll) { const el = list.querySelector('[aria-selected=true]'); if (el) el.scrollIntoView({ block: 'nearest' }) }
  }
  choose(i) {
    const pk = this.pick; if (!pk || pk.closed || !pk.rows[i] || !this.alive(pk.act)) return
    const r = pk.rows[i], dest = pk.dest, rect = pk.rect, btn = pk.btn
    this.closePicker(true)
    if (r.in_focus) { this.openMenu(r.id, rect, btn, 'move'); return }
    const sess = { id: r.id, title: r.title, last_activity: r.last_activity, source: r.source, exists: true }
    this.lastSess = sess
    if (dest === 'now') { this.pop = { id: r.id, dest: 'now', mode: 'add', sess, gen: this.act() }; this.commit(r.id, 'now', {}, 'add', this.pop.gen); return }
    this.openPrompt(r.id, dest, 'add', { sess, anchor: rect })
  }
  closePicker(silent) {
    if (!this.pick) return
    clearTimeout(this.pick.t); this.pick.closed = true; this.pick.el.remove(); const btn = this.pick.btn; this.pick = null
    if (!silent && btn && document.contains(btn)) btn.focus({ preventScroll: true })
    this.flush()
  }
  closeAll(silent) { this.cancelDrag(); this.closeMenu(true); this.closePicker(true); this.cancelPrompt(true); this.closePrompt(true) }
  // ---------------------------------------------------------------- palette entry points (work with the pane hidden)
  // The chat a command acts on is whatever the SDK says is focused when the command RUNS, read together with the scope at that
  // moment; the pane's cached copy (``focusedId``) is only for highlighting a card and is never used to decide a write.
  focusedSession() { return focusedNow() }
  // One reading of "the chat the command is about": the stored id and its owner together, judged against the board the pane is on
  // NOW. Only a chat whose owner (connection AND profile) is this board's is admitted; an unresolved, ambiguous or foreign owner
  // sends nothing. The admission (id, owner, activation) is carried through lookup, menu and toast actions.
  admitFocused() {
    const act = this.act(), id = focusedNow(), owner = id ? focusedOwnerNow() : null
    if (!id) return { act, none: true }
    if (!sameOwner(owner, boardOwnerNow())) return { act, foreign: true, id }
    return { act, id, owner }
  }
  async addFocused(known) {
    const adm = known || this.admitFocused()
    if (adm.none) { this.toast('Open a chat first, then add it to Focus.'); return }
    if (adm.foreign) { this.toast(FOREIGN_CHAT); return }
    const act = adm.act, id = adm.id
    if (!this.alive(act)) return
    try {
      if (this.status !== 'ready') await this.refresh()
      if (!this.alive(act)) return
      const have = this.byId(id)
      if (have) { this.toast(`Already in Focus (${LABEL[have.status]}) \u00b7 ${this.short(have.title)}`, [{ label: 'Move\u2026', fn: () => this.moveFocused(adm) }]); return }
      const r = await this.call(act, '/desktop/sessions?limit=200'); const row = (r.sessions || []).find(s => s.id === id)
      const sess = row ? { id, title: row.title, last_activity: row.last_activity, source: row.source, exists: true } : { id, title: 'This chat', last_activity: Date.now(), exists: true }
      this.addNow(sess, act)
    } catch (e) { if (!isStale(e)) this.toast('Couldn\u2019t add that chat: ' + parseErr(e).detail) }
  }
  async moveFocused(known) {
    const adm = known || this.admitFocused()
    if (adm.none) { this.toast('Open a chat first.'); return }
    if (adm.foreign) { this.toast(FOREIGN_CHAT); return }
    const act = adm.act, id = adm.id
    if (!this.alive(act)) return
    if (this.status !== 'ready') await this.refresh()
    if (!this.alive(act)) return
    const it = this.byId(id)
    if (!it) { this.toast('This chat is not in Focus yet.', [{ label: 'Add to Now', fn: () => this.addFocused(adm) }]); return }
    const W = window.innerWidth
    this.openMenu(it.id, { left: W / 2 - 100, right: W / 2 + 100, top: 80, bottom: 80, width: 200, height: 0 }, null, 'move')
  }
  // ---------------------------------------------------------------- the Desktop's session menu (see RowMenu below)
  // Acts for a chat chosen in the Desktop's session menu. ``adm`` is the admission taken when the user chose (the scope generation and
  // the row's durable id; RowMenu has already checked that the row's owner is this board's), so nothing here runs once the scope has moved.
  // The prompt and add paths are the same ones the palette commands use; the chat is not anchored to any card on the board.
  async actOnRow(adm, choice, o) {
    const act = adm.act, id = adm.id
    if (!this.alive(act)) return
    try {
      if (this.status !== 'ready') await this.refresh()
      if (!this.alive(act)) return
      const it = this.byId(id), anchor = o && o.rect ? o.rect : null
      if (choice === 'remove') { if (!it) { this.toast('This chat is not in Focus.'); return } this.markDone(it.id); return }
      if (it) {
        if (!it.exists) { this.toast('That chat no longer exists. Remove it from Focus?', [{ label: 'Remove', fn: () => this.markDone(it.id) }]); return }
        if (it.status === choice) {
          if (choice === 'now') { this.toast(`Already in Now \u00b7 ${this.short(it.title)}`); return }
          this.openPrompt(it.id, choice, 'edit', { gen: act, anchor }); return
        }
        if (choice === 'now') { this.moveNow(it.id); return }
        this.openPrompt(it.id, choice, 'move', { gen: act, anchor }); return
      }
      const r = await this.call(act, '/desktop/sessions?limit=200'); const row = (r.sessions || []).find(s => s.id === id)
      const sess = row ? { id, title: row.title, last_activity: row.last_activity, source: row.source, exists: true } : { id, title: (o && o.title) || 'This chat', last_activity: Date.now(), exists: true }
      if (!this.alive(act)) return
      this.lastSess = sess
      if (choice === 'now') this.addNow(sess, act); else this.openPrompt(id, choice, 'add', { sess, anchor, gen: act })
    } catch (e) { if (!isStale(e)) this.toast('Couldn\u2019t add that chat: ' + parseErr(e).detail) }
  }
  // ---------------------------------------------------------------- drag (pointer events only)
  onDown(e) {
    if (!this.evOk()) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    const card = e.target.closest('.hf-card'); if (!card || card.classList.contains('ghost') || !this.root.contains(card)) return
    if (e.target.closest('[data-more],[data-gen],[data-rm]')) return
    if (this.pd) this.endPd()
    const grip = !!e.target.closest('.hf-lead'), touch = e.pointerType === 'touch' || e.pointerType === 'pen'
    // ``gen`` is the scope generation the pointer went down in; every later step of this gesture (timer, move, drop) is fenced by it
    const pd = this.pd = { id: e.pointerId, x: e.clientX, y: e.clientY, card, itemId: card.dataset.id, touch, grip, started: false, t: null, gen: this.gen }
    if (touch && !grip) pd.t = setTimeout(() => { if (this.pd !== pd || !this.pdOk()) return; if (!pd.started && !pd.moved) { this.startDrag(pd.x, pd.y); if (navigator.vibrate) try { navigator.vibrate(12) } catch (_) { /* no haptics */ } } }, 200)
    document.addEventListener('pointermove', this._mv); document.addEventListener('pointerup', this._up); document.addEventListener('pointercancel', this._cn)
  }
  // Whether the pointer gesture in progress still belongs to the live scope. A change is noticed here even when nothing else has
  // nudged the engine; the gesture is then dropped (syncScope cancels it) and nothing it was about to do happens.
  pdOk() {
    if (!this.pd) return false
    const g = this.syncScope()
    if (this.dead || !this.pd || this.pd.gen !== g) { this.endPd(); return false }
    return true
  }
  endPd() {
    if (this.pd && this.pd.t) clearTimeout(this.pd.t); this.pd = null
    document.removeEventListener('pointermove', this._mv); document.removeEventListener('pointerup', this._up); document.removeEventListener('pointercancel', this._cn)
    if (this.dirty && !this.drag) { this.dirty = false; this.render() }
  }
  onMove(e) {
    const pd = this.pd; if (!pd || e.pointerId !== pd.id || !this.pdOk()) return
    const dx = e.clientX - pd.x, dy = e.clientY - pd.y, dist = Math.hypot(dx, dy)
    if (!pd.started) {
      if (pd.touch && !pd.grip) { if (dist > 10) { pd.moved = true; clearTimeout(pd.t); this.endPd() } return }
      if (dist >= 4) this.startDrag(e.clientX, e.clientY); else return
    }
    this.px = e.clientX; this.py = e.clientY; this.moveDrag()
  }
  startDrag(x, y) {
    const pd = this.pd; if (!pd || this.drag || !this.pdOk()) return
    this.closeMenu(true); this.closePicker(true)
    pd.started = true; const card = pd.card, r = card.getBoundingClientRect()
    const cl = document.createElement('div'); cl.className = 'hf-clone hf-layer'; cl.style.width = r.width + 'px'
    cl.innerHTML = card.outerHTML; const inner = cl.firstChild; inner.classList.remove('is-src', 'pulse'); inner.removeAttribute('tabindex'); inner.removeAttribute('title')
    inner.querySelectorAll('[data-hf-slot]').forEach(s => { s.removeAttribute('data-hf-slot'); s.querySelectorAll('[data-hf-dotw]').forEach(w => w.remove()) }) // the copy never carries a dot: the live one stays in its card, and the grabber shows
    document.body.appendChild(cl)
    this.drag = { itemId: pd.itemId, card, clone: cl, ox: pd.x - r.left, oy: pd.y - r.top, over: null, scroll0: this.root.querySelector('.hf-scroll').scrollTop }
    card.classList.add('is-src', 'is-drag'); document.body.classList.add('hf-dragging')
    this.px = x; this.py = y
    const sc = this.root.querySelector('.hf-scroll'), cr = sc.getBoundingClientRect()
    const need = Array.from(this.root.querySelectorAll('.hf-sec[data-drop]')).some(el => { const rr = el.getBoundingClientRect(); return rr.top < cr.top - 1 || rr.top + 26 > cr.bottom })
    if (need) this.showStrip()
    this.moveDrag(); this.autoLoop()
  }
  showStrip() {
    const it = this.by(this.drag.itemId); const st = document.createElement('div'); st.className = 'hf-strip'; st.setAttribute('aria-hidden', 'true')
    st.innerHTML = ST.map(s => `<div class="hf-dz${it.status === s ? ' here' : ''}" data-drop="${s}">${LABEL[s]}<small>${it.status === s ? 'current' : s === 'now' ? 'no prompt' : s === 'waiting' ? 'asks: waiting on' : s === 'snoozed' ? 'asks: when' : 'asks: when or why'}</small></div>`).join('')
    this.root.appendChild(st); this.strip = st
    const sc = this.root.querySelector('.hf-scroll'); st.style.top = (sc.offsetTop + 4) + 'px'
  }
  moveDrag() {
    const d = this.drag; if (!d) return
    d.clone.style.transform = `translate(${this.px - d.ox}px,${this.py - d.oy}px)`
    const els = document.elementsFromPoint(this.px, this.py); let tgt = null
    for (const el of els) { const t = el.closest && el.closest('[data-drop]'); if (t && this.root.contains(t)) { tgt = t; break } }
    d.clone.style.opacity = tgt && tgt.classList.contains('hf-dz') ? '.45' : '' // keep the strip's labels readable under the ghost
    if (d.over && d.over.el !== tgt) d.over.el.classList.remove('drop-hover')
    if (tgt) { const dest = tgt.dataset.drop, it = this.by(d.itemId); d.over = { el: tgt, dest }; if (dest !== it.status) tgt.classList.add('drop-hover') } else d.over = null
  }
  autoLoop() {
    const d = this.drag; if (!d) return
    const c = this.root.querySelector('.hf-scroll')
    if (c && c.scrollHeight > c.clientHeight + 1) { const r = c.getBoundingClientRect(); if (this.px >= r.left && this.px <= r.right && this.py >= r.top && this.py <= r.bottom) { if (this.py < r.top + 34) c.scrollTop -= 10; else if (this.py > r.bottom - 34) c.scrollTop += 10 } }
    d.raf = requestAnimationFrame(() => this.autoLoop())
  }
  cleanupDrag() {
    const d = this.drag; if (!d) return
    cancelAnimationFrame(d.raf); d.clone.remove(); d.card.classList.remove('is-src', 'is-drag')
    if (d.over) d.over.el.classList.remove('drop-hover')
    if (this.root) this.root.querySelectorAll('.drop-hover').forEach(x => x.classList.remove('drop-hover'))
    if (this.strip) { this.strip.remove(); this.strip = null }
    document.body.classList.remove('hf-dragging'); this.drag = null
    if (this.dirty && !this.pd) { this.dirty = false; this.render() }
  }
  onUp(e) {
    const pd = this.pd; if (!pd || e.pointerId !== pd.id) return
    if (!this.pdOk()) { this.cleanupDrag(); return }
    const d = this.drag, act = pd.gen
    if (d) {
      const over = d.over, id = d.itemId; this.cleanupDrag(); this.endPd()
      this.justDragged = true; setTimeout(() => { this.justDragged = false }, 60)
      if (over) {
        const it = this.by(id)
        if (over.dest === it.status) { this.toast('Already in ' + LABEL[it.status] + '. Use \u22ef to edit its note.'); this.flush(); return }
        this.beginMove(id, over.dest, act)
      } else this.flush()
      return
    }
    this.endPd()
  }
  onCancelPtr(e) {
    const pd = this.pd; if (!pd || e.pointerId !== pd.id) return
    this.syncScope(); if (!this.pd) return
    if (this.drag) { this.cleanupDrag(); this.justDragged = true; setTimeout(() => { this.justDragged = false }, 60) }
    this.endPd(); this.flush()
  }
  cancelDrag() {
    if (this.drag) { this.cleanupDrag(); this.endPd(); this.justDragged = true; setTimeout(() => { this.justDragged = false }, 60); this.say('Drag cancelled. Nothing changed.'); this.flush(); return true }
    return false
  }
  onEscape(e) {
    if (this.drag) { e.preventDefault(); e.stopPropagation(); this.cancelDrag(); return true }
    if (this.pick) { e.preventDefault(); e.stopPropagation(); this.closePicker(); return true }
    if (this.pop) { e.preventDefault(); e.stopPropagation(); this.cancelPrompt(); return true }
    if (this.menuEl) { e.preventDefault(); e.stopPropagation(); this.closeMenu(); return true }
    return false
  }
  onDocPointerDown(ev) {
    const t = ev.target
    if (this.pick && !this.pick.el.contains(t) && !(this.pick.btn && this.pick.btn.contains(t))) this.closePicker(true)
    if (this.pop && this.popEl && !this.popEl.contains(t) && !(t.closest && t.closest('.hf-toast'))) this.cancelPrompt()
    if (this.menuEl && !this.menuEl.contains(t) && !(this.menuFor && this.menuFor.opener && this.menuFor.opener.contains && this.menuFor.opener.contains(t) && t.closest('[data-more]'))) this.closeMenu(true)
  }
}

// ============================================================================ "Focus ›" in the Desktop's session menu
// The Desktop's session menu (right-click on a Sessions row, and the row's ⋯ button) is built in core with no plugin seam, so this
// is the one place the plugin reaches into the host's DOM: it watches for that Radix menu opening and adds one submenu item.
// It fails closed (nothing is added) when anything it relies on is missing or ambiguous, and it never throws into the host.
// What it relies on, all of it checked on every opening:
//   * the menu is a role=menu in the body's portal (or the browser-hosted Desktop's portal host under <body>) whose aria-label is the host's own
//     session-menu string: read from the row's own ⋯ button (its aria-label is that string, or "<string>: <title>" in the Portal shell), which
//     the host translates and words per shell ("Session actions" in the classic shell, "Chat actions" in the Portal shell of 1.0.0);
//   * the row it was opened on carries the plugin's hidden marker (data-hf-sid, rendered through the sessionRow.trailing slot, which
//     hands the plugin the row's durable session id), and exactly one such row is open;
//   * the menu has a submenu item (the first one: "Appearance") and a plain item to copy the look from; without a submenu item the new item
//     goes at the end of the identity group (before the menu's second separator). Icons are <i> (classic) or <svg> (Portal pixel icons).
// Whenever a menu that looks like a session menu is NOT touched, one console.debug line says why and <html data-hf-menu-miss> carries the reason.
// The submenu panel lives inside the host's menu element, so Radix treats clicks and focus in it as inside its own menu.
const RM_CHOICES = [['now', 'Now'], ['waiting', 'Waiting\u2026'], ['snoozed', 'Snoozed\u2026'], ['backlog', 'Backlog\u2026']]
// the board's own scope, or null when it is not fully known (an unknown scope never admits anything)
const boardScope = () => {
  const c = atomGet(host.state && host.state.connectionId), p = atomGet(host.state && host.state.profile)
  return typeof c === 'string' && c.trim() && typeof p === 'string' && p.trim() ? { connectionId: c.trim(), profile: p.trim().toLowerCase() } : null
}
const plain = o => ({ left: o.left, right: o.right, top: o.top, bottom: o.bottom, width: o.width, height: o.height })
class RowMenu {
  constructor(en) { this.en = en; this.mo = null; this.cur = null; this.keyFn = e => this.onKey(e) }
  start() {
    if (this.mo || typeof MutationObserver !== 'function' || !document.body) return
    this.mo = new MutationObserver(recs => this.onMut(recs)); this.mo.observe(document.body, { childList: true })
    // the browser-hosted Desktop portals every Radix menu into a persistent host div under <body> instead of <body> itself
    document.querySelectorAll('body > [data-browser-portal-host]').forEach(h => this.mo.observe(h, { childList: true }))
  }
  stop() { if (this.mo) { this.mo.disconnect(); this.mo = null } this.teardown(); this.clearMiss() }
  restart() { this.stop(); if (!this.en.dead) this.start() } // a scope change: everything injected in the old scope goes, and the watch starts over
  onMut(recs) {
    try {
      for (const r of recs) {
        r.removedNodes.forEach(n => { if (this.cur && n.nodeType === 1 && (n === this.cur.menu || n.contains(this.cur.menu))) this.teardown() })
        r.addedNodes.forEach(n => { if (n.nodeType !== 1) return; if (n.hasAttribute('data-browser-portal-host') && this.mo) this.mo.observe(n, { childList: true }); this.consider(n, 0) })
      }
    } catch (_) { this.teardown() }
  }
  menuLabel() { const k = document.querySelector('[data-session-actions]'), l = k && k.getAttribute('aria-label'); return l && l.trim() ? l.trim() : 'Session actions' }
  // The menu's aria-label is the host's own string for "session menu". It is accepted when the opener row's own menu button says so (that
  // button's aria-label is the string, or "<string>: <title>"), when a row button of the classic shell does, or when it is one of the two
  // strings the Desktop is known to use. Anything else (a tab menu, a project menu) is not ours.
  labelOk(menu, row) {
    const l = (menu.getAttribute('aria-label') || '').trim(); if (!l) return false
    if (l === this.menuLabel() || l === 'Session actions' || l === 'Chat actions') return true
    return !!row && Array.from(row.querySelectorAll('[aria-haspopup="menu"][aria-label],[data-session-actions][aria-label]')).some(b => { const a = (b.getAttribute('aria-label') || '').trim(); return a === l || a.startsWith(l + ': ') })
  }
  // Silent failure made visible: one debug line and a reason on <html>; nothing user-facing. Cleared by the next injection and on stop().
  miss(reason, detail) {
    try {
      document.documentElement.setAttribute('data-hf-menu-miss', reason)
      console.debug('[hermes-focus] session menu not extended: ' + reason + (detail ? ' (' + detail + ')' : ''))
    } catch (_) { /* nothing to report to */ }
  }
  clearMiss() { try { document.documentElement.removeAttribute('data-hf-menu-miss') } catch (_) { /* nothing to clear */ } }
  // Everything but the board itself: the engine is alive, the plugin is on and the scope is fully known.
  usable() {
    const en = this.en
    if (en.dead || !SUPPORTED) return false
    en.syncScope() // the engine's own view of the scope must be the live one before its status is believed
    const d = atomGet(host.pluginDecisions); if (d && typeof d === 'object' && d[ID] === false) return false // the plugin switched off in Settings
    return !!boardScope() && epochNow() >= 0
  }
  eligible() { return this.usable() && this.en.status === 'ready' }
  // The board is not loaded (its scope moved, or its last read failed): read it now and look at the same menu once more when the read
  // settles. One read per opening; a board that still cannot be read leaves the menu alone and says so (not-ready).
  load(node, again) {
    if (again) return this.miss('not-ready')
    const en = this.en, gen = en.gen, cyc = en.cyc
    // a read of this scope already in flight (the scope change's own) is waited on, not doubled
    const read = cyc && cyc.gen === gen && !cyc.dead ? new Promise(res => cyc.waiters.push(res)) : en.refresh(true)
    Promise.resolve(read).then(() => {
      if (!en.dead && this.mo && en.gen === gen && node.isConnected && !this.cur) this.consider(node, 0, true)
    }, () => { /* never into the host */ })
  }
  consider(node, tries, again) {
    try {
      if (this.cur) { if (this.cur.menu.isConnected) return; this.teardown() }
      const menu = node.matches('[role=menu]') ? node : node.querySelector('[role=menu]')
      if (!menu) { if (tries < 3 && node.hasAttribute('data-radix-popper-content-wrapper')) requestAnimationFrame(() => { if (node.isConnected) this.consider(node, tries + 1) }); return }
      if (menu.hasAttribute('data-hf-rm') || menu.hasAttribute('aria-labelledby') || /sub-content/.test(menu.getAttribute('data-slot') || '')) return // ours already, or a submenu of the host's menu
      const row = this.openerRow()
      // is this a session menu at all? (an open marked row, or the host's session-menu label); other menus are none of our business and stay silent
      const marked = document.querySelectorAll('[data-hermes-context-menu-trigger][data-state="open"] [data-hf-sid]').length
      if (!row && !marked && !this.labelOk(menu, null)) return
      const label = menu.getAttribute('aria-label') || ''
      if (!row) return this.miss(marked ? 'no-single-open-row' : 'no-marked-row', label)
      if (!this.labelOk(menu, row)) return this.miss('label-mismatch', label)
      if (!this.usable()) return this.miss('not-ready')
      if (this.en.status !== 'ready') return this.load(node, again)
      const ids = new Set(Array.from(row.querySelectorAll('[data-hf-sid]')).map(m => m.getAttribute('data-hf-sid'))); if (ids.size !== 1) return this.miss('row-marker')
      const id = Array.from(ids)[0]; if (!id) return this.miss('row-marker')
      const own = this.ownerOf(row, id); if (own.kind === 'unknown') return this.miss('owner-unknown')
      this.inject(menu, row, id, own)
    } catch (e) { this.teardown(); this.miss('error', e && e.message) }
  }
  // The row the open menu belongs to: the one open context-menu trigger (or ⋯ button) that carries the plugin's marker. Tab-strip
  // and other menus have no marker, so they are never touched.
  openerRow() {
    const c = new Set(), one = t => !!t && new Set(Array.from(t.querySelectorAll('[data-hf-sid]')).map(m => m.getAttribute('data-hf-sid'))).size === 1 // a row, not a zone that holds many rows
    document.querySelectorAll('[data-hermes-context-menu-trigger][data-state="open"]').forEach(t => { if (one(t)) c.add(t) })
    document.querySelectorAll('[data-session-actions][data-state="open"],[aria-haspopup="menu"][data-state="open"]').forEach(b => { const t = b.closest('[data-hermes-context-menu-trigger]'); if (one(t)) c.add(t) }) // the row's ⋯ button (classic: data-session-actions; Portal: a plain menu button)
    return c.size === 1 ? Array.from(c)[0] : null
  }
  // Who owns the chat on this row, judged against the board the pane is on: ok | foreign | unknown (unknown adds nothing).
  // An owner-grouped sidebar names each row's exact (connection, profile) on its group; a flat list is the active scope's own chats,
  // and when the row is the focused chat the SDK's published owner of it must agree as well.
  ownerOf(row, id) {
    const board = boardScope(); if (!board) return { kind: 'unknown' }
    const g = row.closest('[data-gateway-group]')
    if (g) {
      let a = null; try { a = JSON.parse(g.getAttribute('data-gateway-group')) } catch (_) { return { kind: 'unknown' } }
      if (!Array.isArray(a) || a.length !== 2 || typeof a[0] !== 'string' || typeof a[1] !== 'string') return { kind: 'unknown' }
      const cid = a[0].trim(), pr = a[1].trim().toLowerCase()
      if (!cid || !pr || /^messaging:/.test(cid) || pr[0] === '[') return { kind: 'unknown' }
      return { kind: sameOwner({ connectionId: cid, profile: pr }, board) ? 'ok' : 'foreign' }
    }
    if (document.querySelector('[data-gateway-group],[data-gateway-section]')) return { kind: 'unknown' } // grouped sidebar, but this row is outside any owner group
    const fid = focusedNow()
    if (fid) { const it = this.en.byId(id); if (fid === id || !!(it && it.lineage && it.lineage.includes(fid))) return { kind: sameOwner(focusedOwnerNow(), board) ? 'ok' : 'foreign' } }
    return { kind: 'ok' }
  }
  inject(menu, row, id, own) {
    const kids = Array.from(menu.children), isI = c => c.getAttribute('role') === 'menuitem'
    const glyphs = el => Array.from(el.children).filter(c => c.tagName === 'I' || c.tagName.toLowerCase() === 'svg') // classic: <i class=codicon>; Portal: pixel <svg class=codicon>
    const seps = kids.filter(c => c.getAttribute('role') === 'separator'), sep = seps[0]
    // the submenu item that sits in the identity group (before the host's second separator): "Appearance". A later submenu ("Move to project") is not it.
    const sub = kids.slice(0, seps.length >= 2 ? kids.indexOf(seps[1]) : kids.length).find(c => isI(c) && c.getAttribute('aria-haspopup') === 'menu')
    const tpl = kids.find(c => isI(c) && !c.hasAttribute('aria-haspopup') && !c.hasAttribute('data-disabled') && c.getAttribute('data-variant') !== 'destructive' && c.querySelector(':scope > span') && glyphs(c).length > 0)
    // no submenu item to sit after: the end of the identity group (the host's second separator) is the place; with fewer separators there is none
    const before = !sub && seps.length >= 2 ? seps[1] : null
    if (!tpl) return this.miss('no-template')
    if (!sub && !before) return this.miss('no-anchor')
    const trig = (sub || tpl).cloneNode(true)
    const spans = trig.querySelectorAll(':scope > span'), icons = glyphs(trig)
    if (spans.length !== 1 || icons.length < (sub ? 2 : 1)) return this.miss('item-shape') // the host changed its menu item: add nothing
    const t = document.createElement('template'); t.innerHTML = ic('focus'); icons[0].replaceWith(t.content.firstChild)
    spans[0].textContent = 'Focus'
    if (!sub) { // a plain item dressed as a submenu trigger: aria for it, and a chevron borrowed from the glyph's own element type
      trig.setAttribute('aria-haspopup', 'menu'); trig.removeAttribute('data-variant'); trig.setAttribute('data-slot', 'context-menu-sub-trigger')
      const chev = glyphs(trig)[0].cloneNode(false); chev.setAttribute('class', (chev.getAttribute('class') || '') + ' ml-auto'); chev.style.marginLeft = 'auto'; chev.innerHTML = '<path d="M6 4l4 4-4 4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>'
      if (chev.tagName.toLowerCase() === 'svg') { chev.setAttribute('viewBox', '0 0 16 16'); chev.setAttribute('width', '1em'); chev.setAttribute('height', '1em') } else chev.className = 'codicon codicon-chevron-right ml-auto'
      trig.appendChild(chev)
    }
    ;['id', 'data-radix-collection-item', 'data-highlighted', 'aria-disabled', 'data-disabled'].forEach(a => trig.removeAttribute(a))
    trig.setAttribute('aria-expanded', 'false'); trig.setAttribute('data-state', 'closed'); trig.setAttribute('data-hf-rm-trigger', ''); trig.setAttribute('tabindex', '-1')
    const titleEl = row.querySelector('[data-slot=row-button]')
    const cur = this.cur = { menu, row, id, own, trig, tpl, sep: sep || null, panel: null, open: false, scope: scopeNow(), title: titleEl ? titleEl.textContent.trim().slice(0, 120) : '', tOpen: null, tClose: null, noRefocus: false }
    menu.setAttribute('data-hf-rm', ''); if (sub) sub.after(trig); else before.before(trig); this.clearMiss()
    menu.addEventListener('focusScope.autoFocusOnUnmount', e => { if (cur.noRefocus) e.preventDefault() }) // a prompt that opens next keeps the focus (Radix would hand it back to the row)
    trig.addEventListener('pointerenter', e => { if (e.pointerType && e.pointerType !== 'mouse') return; clearTimeout(cur.tClose); trig.focus({ preventScroll: true }); clearTimeout(cur.tOpen); cur.tOpen = setTimeout(() => this.openPanel(cur, false), 100) })
    trig.addEventListener('pointerleave', () => clearTimeout(cur.tOpen))
    trig.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); if (cur.open) this.closePanel(cur, true); else this.openPanel(cur, false) })
    menu.addEventListener('pointerover', e => { // moving to any other item of the menu folds the panel away; moving into it keeps it
      const m = e.target.closest && e.target.closest('[role=menuitem],[role=menuitemradio]'); if (!m) return
      if (m === trig || (cur.panel && cur.panel.contains(m))) { clearTimeout(cur.tClose); return }
      clearTimeout(cur.tOpen); if (cur.open) { clearTimeout(cur.tClose); cur.tClose = setTimeout(() => this.closePanel(cur, false), 140) }
    })
    window.addEventListener('keydown', this.keyFn, true) // window, capture: ahead of Radix's own Escape and arrow handling
  }
  teardown() {
    const c = this.cur; this.cur = null; if (!c) return
    clearTimeout(c.tOpen); clearTimeout(c.tClose); window.removeEventListener('keydown', this.keyFn, true)
    try { if (c.panel) c.panel.remove(); c.trig.remove(); c.menu.removeAttribute('data-hf-rm'); c.menu.removeAttribute('data-hf-rm-open') } catch (_) { /* gone with the menu */ }
  }
  // ---------------------------------------------------------------- the panel
  panelItems(cur) {
    const own = cur.own, en = this.en, it = own.kind === 'ok' ? en.byId(cur.id) : null, tpl = cur.tpl
    const mk = (key, label, glyph, checked) => {
      const el = tpl.cloneNode(false)
      ;['id', 'data-radix-collection-item', 'data-highlighted', 'aria-disabled', 'data-disabled'].forEach(a => el.removeAttribute(a))
      el.setAttribute('role', key === 'remove' ? 'menuitem' : 'menuitemradio'); if (key !== 'remove') el.setAttribute('aria-checked', String(!!checked))
      el.setAttribute('tabindex', '-1'); el.setAttribute('data-hf-choice', key)
      el.innerHTML = ic(glyph) + '<span>' + esc(label) + '</span>' + (checked ? ic('check', 'hf-rm-check') : '')
      return el
    }
    const L = RM_CHOICES.map(([k, label]) => mk(k, label, k, !!it && it.status === k))
    if (it) { if (cur.sep) L.push(cur.sep.cloneNode(true)); L.push(mk('remove', 'Remove from Focus', 'remove', false)) }
    return L
  }
  items(cur) { return cur.panel ? Array.from(cur.panel.querySelectorAll('[data-hf-choice]')) : [] }
  openPanel(cur, focusFirst) {
    if (this.cur !== cur || !cur.menu.isConnected) return
    if (cur.open) { if (focusFirst) { const f = this.items(cur)[0]; if (f) f.focus({ preventScroll: true }) } return }
    const { menu, trig } = cur
    const p = document.createElement('div')
    p.className = menu.className // the host menu's own surface (border, blur, radius, animation), so light and dark both match
    p.setAttribute('role', 'menu'); p.setAttribute('aria-label', 'Focus'); p.setAttribute('aria-orientation', 'vertical'); p.setAttribute('data-state', 'open'); p.setAttribute('data-side', 'right'); p.setAttribute('data-orientation', 'vertical'); p.setAttribute('data-hf-sub', ''); p.tabIndex = -1
    this.panelItems(cur).forEach(x => p.appendChild(x))
    p.style.cssText = 'position:absolute;left:100%;margin-left:-2px;visibility:hidden;outline:none'
    menu.setAttribute('data-hf-rm-open', ''); menu.appendChild(p); cur.panel = p; cur.open = true
    trig.setAttribute('aria-expanded', 'true'); trig.setAttribute('data-state', 'open'); trig.setAttribute('aria-controls', (p.id = 'hf-rm-sub'))
    p.style.top = (trig.offsetTop - 5) + 'px'
    const mr = menu.getBoundingClientRect(); let pr = p.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight
    if (mr.right + pr.width > W - 8 && mr.left - pr.width >= 8) { p.style.left = 'auto'; p.style.right = '100%'; p.style.marginLeft = '0'; p.style.marginRight = '-2px'; p.setAttribute('data-side', 'left') }
    pr = p.getBoundingClientRect()
    if (pr.bottom > H - 8) p.style.top = (parseFloat(p.style.top) - Math.min(pr.bottom - (H - 8), Math.max(0, pr.top - 8))) + 'px'
    p.style.visibility = ''
    p.addEventListener('click', e => { const el = e.target.closest('[data-hf-choice]'); if (!el) return; e.stopPropagation(); e.preventDefault(); this.pick(cur, el.getAttribute('data-hf-choice')) })
    p.addEventListener('pointermove', e => { const el = e.target.closest('[data-hf-choice]'); if (el && document.activeElement !== el) el.focus({ preventScroll: true }) })
    p.addEventListener('pointerleave', () => { if (this.items(cur).includes(document.activeElement)) p.focus({ preventScroll: true }) })
    if (focusFirst) { const f = this.items(cur)[0]; if (f) f.focus({ preventScroll: true }) }
  }
  closePanel(cur, focusTrig) {
    if (!cur.open) return
    cur.open = false; clearTimeout(cur.tClose)
    try {
      if (cur.panel) { cur.panel.remove(); cur.panel = null }
      cur.menu.removeAttribute('data-hf-rm-open'); cur.trig.setAttribute('aria-expanded', 'false'); cur.trig.setAttribute('data-state', 'closed'); cur.trig.removeAttribute('aria-controls')
      if (focusTrig) cur.trig.focus({ preventScroll: true })
    } catch (_) { /* gone with the menu */ }
  }
  // ---------------------------------------------------------------- keyboard (Radix cannot see items it did not render, so the arrows around ours are handled here)
  onKey(e) {
    const cur = this.cur
    try {
      if (!cur || !cur.menu.isConnected) return
      const a = document.activeElement, k = e.key, eat = () => { e.preventDefault(); e.stopPropagation() }
      const inPanel = !!cur.panel && cur.panel.contains(a), onTrig = a === cur.trig
      const reg = from => { // the host's own focusable items, in menu order, not counting ours
        const L = Array.from(cur.menu.children).filter(c => c.getAttribute('role') === 'menuitem' && c !== cur.trig && c.hasAttribute('data-radix-collection-item') && !c.hasAttribute('data-disabled'))
        return from === 'first' ? L[0] : from === 'last' ? L[L.length - 1] : L
      }
      if (inPanel) {
        const L = this.items(cur), i = L.indexOf(a)
        if (k === 'ArrowDown' || k === 'ArrowUp') { eat(); if (L.length) L[(i + (k === 'ArrowDown' ? 1 : -1) + L.length) % L.length].focus({ preventScroll: true }) }
        else if (k === 'Home' || k === 'End') { eat(); const f = k === 'Home' ? L[0] : L[L.length - 1]; if (f) f.focus({ preventScroll: true }) }
        else if (k === 'ArrowLeft' || k === 'Escape') { eat(); this.closePanel(cur, true) }
        else if ((k === 'Enter' || k === ' ') && i >= 0) { eat(); this.pick(cur, L[i].getAttribute('data-hf-choice')) }
        else if (k === 'ArrowRight' || k === 'Tab' || (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)) eat()
        return
      }
      if (onTrig) {
        if (k === 'ArrowRight' || k === 'Enter' || k === ' ') { eat(); this.openPanel(cur, true) }
        else if (k === 'Escape' && cur.open) { eat(); this.closePanel(cur, true) }
        else if (k === 'ArrowDown' || k === 'ArrowUp') {
          eat(); this.closePanel(cur, false)
          const all = reg(), at = Array.from(cur.menu.children), me = at.indexOf(cur.trig)
          const pick = k === 'ArrowDown' ? at.slice(me + 1).find(c => all.includes(c)) || all[0] : at.slice(0, me).reverse().find(c => all.includes(c)) || all[all.length - 1]
          if (pick) pick.focus({ preventScroll: true })
        } else if (k === 'Home' || k === 'End') { eat(); this.closePanel(cur, false); const f = reg(k === 'Home' ? 'first' : 'last'); if (f) f.focus({ preventScroll: true }) }
        else if (k === 'Tab' || (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey)) eat()
        return
      }
      // focus is on a host item right next to ours: step onto it from either side
      if (k === 'ArrowDown' && a === cur.trig.previousElementSibling) { eat(); cur.trig.focus({ preventScroll: true }) }
      else if (k === 'ArrowUp' && a === cur.trig.nextElementSibling) { eat(); cur.trig.focus({ preventScroll: true }) }
    } catch (_) { this.teardown() }
  }
  // ---------------------------------------------------------------- choosing
  // The admission happens HERE, when the user chooses: the scope generation is captured now, and the row is read again from the page
  // (it must still be the same chat, owned by the board's own connection and profile) before anything is asked of the server.
  admit(cur) {
    const en = this.en
    if (en.dead || cur.scope !== scopeNow() || !cur.row.isConnected) return { stale: true }
    const ids = new Set(Array.from(cur.row.querySelectorAll('[data-hf-sid]')).map(m => m.getAttribute('data-hf-sid')))
    if (ids.size !== 1 || !ids.has(cur.id)) return { stale: true }
    const own = this.ownerOf(cur.row, cur.id)
    if (own.kind === 'unknown') return { stale: true }
    const act = en.act()
    return own.kind === 'foreign' ? { foreign: true, act } : { act, id: cur.id }
  }
  async pick(cur, choice) {
    if (this.cur !== cur) return
    const en = this.en
    try {
      const adm = this.admit(cur), rect = plain(cur.row.getBoundingClientRect()), title = cur.title
      this.closePanel(cur, false)
      cur.noRefocus = !adm.stale && !adm.foreign && (choice === 'waiting' || choice === 'snoozed' || choice === 'backlog')
      await this.closeHost(cur)
      if (en.dead) return
      if (adm.stale) { en.toast('Focus switched profile; nothing was changed.'); return }
      if (adm.foreign) { en.toast(FOREIGN_CHAT); return }
      await en.actOnRow(adm, choice, { rect, title })
    } catch (_) { /* never into the host */ }
  }
  // Closes the whole host menu the way the user would (Escape), and waits until Radix has taken it out of the page.
  async closeHost(cur) {
    for (let n = 0; n < 3 && cur.menu.isConnected; n++) {
      try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })) } catch (_) { /* no keyboard events */ }
      const t0 = Date.now(); while (cur.menu.isConnected && Date.now() - t0 < 500) await new Promise(r => setTimeout(r, 25))
    }
  }
}

// ============================================================================ React glue
function FocusPane() {
  if (!SUPPORTED) return jsx('div', { className: 'hf-root', 'data-hermes-focus': '', 'data-incompatible': '' }, jsx('div', { className: 'hf-fail', role: 'alert' }, jsx('b', null, 'Needs a newer Hermes Desktop'), jsx('p', null, 'Focus keeps each profile and connection apart using an SDK feature this Desktop does not have yet (useGatewayActivationEpoch). Update Hermes Desktop to use Focus.')))
  const epoch = useGatewayActivationEpoch(), profile = useValue(host.state.profile)
  const focused = useValue(host.state.focusedStoredSessionId)
  const visible = paneVisible ? useValue(paneVisible) : true // paneVisible is fixed at register(), so hook order is stable
  const en = engine
  const dotKey = useSyncExternalStore(en ? en.subDots : noSub, en ? en.getDotKey : noKey) // which dots the cards want: "<scope generation>\u0002<id>\u0001<id>..."
  const ref = useRef(null), holder = useRef(null)
  useEffect(() => { const en = engine, el = ref.current; if (!en) return undefined; en.attach(el, holder.current); return () => en.detach(el) }, [])
  useLayoutEffect(() => { if (engine) engine.adoptDots() }, [dotKey]) // new dots are committed into the holder: move them into their cards before the browser paints
  useEffect(() => { if (engine) engine.setVisible(visible !== false) }, [visible])
  useEffect(() => { if (engine) engine.setFocused(focused || null) }, [focused])
  useEffect(() => { if (engine) engine.syncScope() }, [epoch, profile]) // the engine also watches the scope itself, so this is only a nudge
  const cut = dotKey.indexOf('\u0002'), gen = dotKey.slice(0, Math.max(cut, 0)), ids = HAS_DOT && cut >= 0 && dotKey.length > cut + 1 ? dotKey.slice(cut + 1).split('\u0001') : []
  // Hidden holder: one real SDK dot per visible card. box (stays here, React's) > dw (moved into the card by the engine) > <SessionStatusDot>.
  const dots = ids.map(id => jsx('span', { 'data-hf-dotbox': id, children: jsx('span', { className: 'hf-dw', 'data-hf-dotw': id, children: jsx(SDK.SessionStatusDot, { storedSessionId: id }) }) }, gen + ':' + id))
  return jsx(Fragment, { children: [jsx('div', { ref, className: 'hf-root', 'data-hermes-focus': '' }, 'root'), jsx('div', { ref: holder, hidden: true, 'data-hf-dots': '', children: dots }, 'dots')] })
}
const noSub = () => () => {}, zero = () => 0, noKey = () => ''
// Every row carries a hidden marker with its durable session id: it is how the session-menu item (RowMenu) learns which row a menu was
// opened on, through the supported row slot instead of guessing from the row's text. It takes no space (display:none).
function RowGlyph({ sessionId }) {
  const en = engine
  useSyncExternalStore(en ? en.subscribe.bind(en) : noSub, en ? en.getVersion : zero)
  const marker = jsx('span', { key: 'm', hidden: true, 'aria-hidden': 'true', 'data-hf-sid': sessionId })
  const it = en ? en.byId(sessionId) : null; if (!it) return marker
  const why = it.status === 'waiting' ? 'Waiting on ' + it.note : it.status === 'snoozed' ? 'until ' + fmtW(it.until, Date.now()) : it.status === 'backlog' ? (it.note || 'review ' + fmtDay(it.review_day, en.todayStr())) : ''
  const label = 'In Focus \u00b7 ' + LABEL[it.status] + (why ? (it.status === 'waiting' ? '' : ' \u00b7 ') + (it.status === 'waiting' ? ' \u00b7 ' : '') + why : '')
  return jsx(Fragment, { children: [marker, jsx('span', { key: 'g', className: 'hf-glyph', title: label.replace(/ \u00b7 \u00b7 /g, ' \u00b7 '), 'aria-label': label.replace(/ \u00b7 \u00b7 /g, ' \u00b7 '), role: 'img', dangerouslySetInnerHTML: { __html: ic('focus') } })] })
}

// Redesign (Portal) shell: the zone that holds Sessions draws no tab strip while Sessions is its active pane (Desktop
// app/redesign/portal-zone-stripless.ts classifyPortalZone: active === 'sessions' -> 'sessions' -> stripVisible:false), so the
// Focus tab docked beside it cannot be picked. This route only fronts the pane and returns to the chat view; the rail row opens it.
function RevealFocus() {
  useEffect(() => { host.revealPane(`${ID}:pane`); host.navigate('/') }, [])
  return null
}

export default {
  id: ID, name: 'Focus',
  register(context) {
    const ctx = context
    const style = document.createElement('style'); style.setAttribute('data-hermes-focus', ''); style.textContent = CSS_TEXT; document.head.appendChild(style)
    if (!SUPPORTED) {
      ctx.register({ id: 'pane', area: PANES_AREA, title: 'Focus', data: { placement: 'left', width: '260px', collapsible: true, hideOnly: true, tabTitle: () => 'Focus', tabTitleText: () => 'Focus', dock: { pane: 'sessions', pos: 'center', enforce: true } }, render: () => jsx(FocusPane, {}) })
      ctx.onDispose(() => style.remove())
      return
    }
    const mine = new Focus(ctx); engine = mine
    const un = []
    paneVisible = typeof host.paneVisibility === 'function' ? host.paneVisibility(`${ID}:pane`) : null
    ctx.register({
      id: 'pane', area: PANES_AREA, title: 'Focus',
      data: {
        placement: 'left', width: '260px', collapsible: true, hideOnly: true,
        tabTitle: () => 'Focus', tabTitleText: () => 'Focus',
        dock: { pane: 'sessions', pos: 'center', enforce: true }
      },
      render: () => jsx(FocusPane, {})
    })
    ctx.register({ id: 'cmd-add', area: PALETTE_AREA, data: { id: 'hermes-focus.add', label: 'Add this chat to Focus', keywords: ['focus', 'triage', 'now', 'waiting', 'snooze', 'backlog'], run: () => mine.addFocused() } })
    ctx.register({ id: 'cmd-move', area: PALETTE_AREA, data: { id: 'hermes-focus.move', label: 'Move this chat in Focus\u2026', keywords: ['focus', 'triage', 'waiting', 'snooze', 'backlog'], run: () => mine.moveFocused() } })
    ctx.register({ id: 'row', area: SESSION_ROW_AREAS.trailing, data: { render: ({ sessionId }) => jsx(RowGlyph, { sessionId }) } })
    // Portal shell only; re-evaluated when the user flips shells (the host mirrors it on <html data-shell>).
    let railOff = null
    const syncRail = () => {
      const portal = document.documentElement.dataset.shell === 'portal' && typeof host.revealPane === 'function' && !!ROUTES_AREA && !!SIDEBAR_NAV_AREA
      if (portal && !railOff) {
        const page = ctx.register({ id: 'rail-page', area: ROUTES_AREA, data: { path: '/hermes-focus' }, render: () => jsx(RevealFocus, {}) })
        const nav = ctx.register({ id: 'rail-nav', area: SIDEBAR_NAV_AREA, data: { path: '/hermes-focus', label: 'Focus', codicon: 'target' } })
        railOff = () => { page(); nav() }
      } else if (!portal && railOff) { railOff(); railOff = null }
    }
    syncRail()
    const shellWatch = new MutationObserver(syncRail); shellWatch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-shell'] })
    un.push(() => shellWatch.disconnect(), () => { if (railOff) railOff() })
    for (const a of [host.state && host.state.connectionId, host.state && host.state.profile]) {
      if (a && typeof a.subscribe === 'function') { const off = a.subscribe(() => { mine.syncScope() }); if (typeof off === 'function') un.push(off) }
    }
    const add = (t, ty, fn, o) => ctx.addEventListener(t, ty, fn, o)
    add(document, 'keydown', e => { if (e.key === 'Escape') mine.onEscape(e) }, true)
    add(document, 'pointerdown', e => mine.onDocPointerDown(e), true)
    add(window, 'focus', () => { if (mine.visible || mine.status !== 'ready') mine.refresh() })
    ctx.setInterval(() => mine.tick(), 30000)
    ctx.onDispose(() => { un.forEach(f => { try { f() } catch (_) { /* gone */ } }); mine.destroy(); style.remove(); if (engine === mine) engine = null })
    mine.rm.start()
    mine.refresh()
  }
}
