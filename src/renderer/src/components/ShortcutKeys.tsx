import { useId } from "react";

/** 首页快捷键示意。键帽随当前指向的工具显示相应数字。
 * @param number 工具对应的数字键
 * @returns 用于提示快捷键的装饰图形
 */
export function ShortcutKeys({ number }: { number: number }) {
    // 多个工作区可同时挂载，各自的渐变和遮罩不能引用隐藏工作区的定义。
    const id = useId();
    return (
        <svg className="shortcut-keys" viewBox="0 0 420 154" aria-hidden="true" focusable="false">
            <defs>
                <linearGradient id={id + "graphite"} x2="25%" y2="100%">
                    <stop stopColor="#536275" />
                    <stop offset=".5" stopColor="#384555" />
                    <stop offset="1" stopColor="#303846" />
                </linearGradient>
                <linearGradient id={id + "mint"} x2="30%" y2="100%">
                    <stop stopColor="#bdffed" />
                    <stop offset=".54" stopColor="#70f1cf" />
                    <stop offset="1" stopColor="#41d5b1" />
                </linearGradient>
                <linearGradient id={id + "edge"}>
                    <stop stopColor="#334155" />
                    <stop offset=".31" stopColor="#242c39" />
                    <stop offset=".38" stopColor="#161d28" />
                    <stop offset="1" stopColor="#202e39" />
                </linearGradient>
                <linearGradient id={id + "rim"}>
                    <stop stopColor="#36af97" />
                    <stop offset=".42" stopColor="#2cbe9d" />
                    <stop offset=".48" stopColor="#148674" />
                    <stop offset="1" stopColor="#31aa93" />
                </linearGradient>
                <pattern id={id + "dots"} width="12" height="12" patternUnits="userSpaceOnUse">
                    <circle cx="2" cy="2" r=".95" fill="currentColor" opacity=".42" />
                </pattern>
                <radialGradient id={id + "fade"}>
                    <stop stopColor="#fff" />
                    <stop offset="1" stopColor="#fff" stopOpacity="0" />
                </radialGradient>
                <mask id={id + "mask"}>
                    <rect width="420" height="154" fill={`url(#${id}fade)`} />
                </mask>
            </defs>
            <g mask={`url(#${id}mask)`}>
                <rect width="420" height="154" fill={`url(#${id}dots)`} />
                <g stroke="currentColor" fill="none" opacity=".44">
                    <path d="M0 118 312 18h116M-10 144 315 40l60 38h50M160 167l255-82M191 4l212 136M80 15l203 130M62 42l170 110" />
                    <path strokeDasharray="4 4" d="m0 97 284-91M51 153l190-61 107 69" />
                </g>
            </g>
            <g stroke="currentColor" fill="none" strokeWidth="1.5" strokeLinecap="round">
                <path d="M83 53h8m-4-4v8m253 29h10m-5-5v10m-85 22h7m-3.5-3.5v7" />
                <circle cx="72" cy="108" r="2.5" />
                <circle cx="332" cy="41" r="2" />
            </g>
            <g transform="translate(98 75)">
                <path fill="#051322" opacity=".25" d="M-5 29 100-5l62 39L51 70Z" />
                <path
                    d="M0 5Q0-2 7-4l86-28q7-2 15 3l44 28q4 3 4 8v10q0 7-8 10L61 55q-8 3-16-2L3 26Q0 24 0 19Z"
                    fill={`url(#${id}edge)`}
                    stroke="#101b27"
                />
                <g transform="matrix(1 -.32 .78 .5 0 0)">
                    <rect
                        width="103"
                        height="68"
                        rx="10"
                        fill={`url(#${id}graphite)`}
                        stroke="#8192a4"
                        strokeWidth="1.5"
                    />
                    <rect x="5" y="5" width="93" height="58" rx="8" fill="none" stroke="#111827" strokeOpacity=".32" />
                    <text x="51" y="45" fill="#f4faff" fontSize="32" fontWeight="600" textAnchor="middle">
                        Ctrl
                    </text>
                </g>
                <path d="m69 43 13-4" stroke="#74fadb" strokeWidth="2.5" strokeLinecap="round" />
            </g>
            <g transform="translate(209 39)">
                <path fill="#04201f" opacity=".24" d="M-2 26 70 4l62 39-73 23Z" />
                <g key={number} className="number-key">
                    <path
                        d="M0 3Q0-2 8-4l52-17q8-3 15 2l43 27q4 3 4 8v11q0 7-8 9L60 54q-8 3-16-2L4 26Q0 24 0 18Z"
                        fill={`url(#${id}rim)`}
                        stroke="#117668"
                    />
                    <g transform="matrix(1 -.32 .78 .5 0 0)">
                        <rect
                            width="69"
                            height="68"
                            rx="10"
                            fill={`url(#${id}mint)`}
                            stroke="#b9ffeb"
                            strokeWidth="1.5"
                        />
                        <rect
                            x="5"
                            y="5"
                            width="59"
                            height="58"
                            rx="8"
                            fill="none"
                            stroke="#117560"
                            strokeOpacity=".28"
                        />
                        <text x="34.5" y="48" fill="#103b36" fontSize="40" fontWeight="700" textAnchor="middle">
                            {number}
                        </text>
                    </g>
                </g>
            </g>
        </svg>
    );
}
