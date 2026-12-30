import { useId } from 'react'

export function DevicesArt() {
  const id = useId().replace(/\W/g, '')
  const url = (k: string) => 'url(#' + id + k + ')'
  return (
    <svg className="devices-art" viewBox="0 0 268 174" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id={id + 'body'} x1="0" y1="0" x2=".9" y2=".95">
          <stop stopColor="#fff" />
          <stop offset="1" stopColor="#a7caff" />
        </linearGradient>
        <linearGradient id={id + 'wall'} x1=".2" y1="0" x2=".95" y2=".83">
          <stop stopColor="#76d4ff" />
          <stop offset=".52" stopColor="#3889ff" />
          <stop offset="1" stopColor="#3341db" />
        </linearGradient>
        <linearGradient id={id + 'pane'} x1=".35" y1="0" x2=".68" y2="1">
          <stop stopColor="#d1f9ff" />
          <stop offset="1" stopColor="#78b8ff" />
        </linearGradient>
        <linearGradient id={id + 'side'} x1=".25" x2="1" y1="0" y2=".9">
          <stop stopColor="#8eaeff" />
          <stop offset="1" stopColor="#6369ea" />
        </linearGradient>
        <filter id={id + 'blur'} x="-40%" y="-100%" width="200%" height="300%">
          <feGaussianBlur stdDeviation="8" />
        </filter>
        <clipPath id={id + 'screen'}>
          <rect x="7" y="7" width="116" height="72" rx="5" />
        </clipPath>
      </defs>
      <ellipse cx="152" cy="132" rx="86" ry="12" fill="#2037be" opacity=".28" filter={url('blur')} />
      <ellipse
        cx="141"
        cy="81"
        rx="127"
        ry="39"
        transform="rotate(-14 141 81)"
        stroke="#c7ddff"
        strokeOpacity=".38"
        strokeDasharray="4 5"
      />
      <ellipse
        cx="139"
        cy="82"
        rx="123"
        ry="53"
        transform="rotate(19 139 82)"
        stroke="#d5e7ff"
        strokeOpacity=".21"
      />
      <g transform="matrix(1 .15 -.15 .93 82 18)">
        <path d="M55 78h22l3 21 17 4v4H33v-4l18-4z" fill={url('side')} />
        <path d="M52 80h22l3 18 16 4H31l18-4Z" fill={url('body')} />
        <rect x="3" y="3" width="130" height="88" rx="10" fill={url('side')} />
        <rect width="130" height="87" rx="10" fill={url('body')} />
        <g clipPath={url('screen')}>
          <rect x="7" y="7" width="116" height="72" rx="5" fill={url('wall')} />
          <circle cx="93" cy="30" r="13" fill="#c6f1ff" opacity=".9" />
          <path d="M0 65 38 35a5 5 0 0 1 7 0L72 54l20-13q6-4 10 0l29 18v25H0Z" fill={url('pane')} />
          <path d="m-5 76 33-22q10-7 18-3l21 10L110 40l25 23v23H0Z" fill="#5278f2" />
          <path d="m0 85 48-19q11-5 20-2l12 4 43-15v32Z" fill="#4548d5" />
        </g>
      </g>
      <g transform="rotate(12 183 114)">
        <rect x="170" y="68" width="48" height="84" rx="11" fill="#575bd8" />
        <rect x="166" y="66" width="48" height="84" rx="11" fill={url('body')} />
        <rect x="170" y="70" width="40" height="75" rx="8" fill={url('wall')} />
        <rect x="184" y="72" width="13" height="3" rx="1.5" fill="#315ad4" />
        <path d="M181 109 199 98 193 117 188 111 181 109Z" fill="white" />
        <path d="M181 140h18" stroke="#fff" strokeWidth="2" strokeLinecap="round" />
      </g>
      <path
        d="M46 42c2 12 5 15 16 17-11 2-14 5-16 17-2-12-5-15-16-17 11-2 14-5 16-17Z"
        fill="#d8fbff"
      />
      <path d="M226 21c1 7 4 10 11 11-7 1-10 4-11 11-1-7-4-10-11-11 7-1 10-4 11-11Z" fill="#fff" />
      <circle cx="63" cy="112" r="5" fill="#99eeff" />
      <circle cx="236" cy="97" r="3" fill="#bdeaff" />
    </svg>
  )
}

export function Scene({ green = false }: { green?: boolean }) {
  const id = useId().replace(/\W/g, '') + 'land'
  return (
    <svg
      viewBox="0 0 180 106"
      preserveAspectRatio="xMidYMid slice"
      fill="none"
      className="scene"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id} x1=".3" y1="0" x2=".7" y2="1">
          <stop stopColor={green ? '#58acba' : '#6094ef'} />
          <stop offset=".62" stopColor={green ? '#b4f4c8' : '#cfdffd'} />
          <stop offset="1" stopColor="#ffd5ad" />
        </linearGradient>
      </defs>
      <rect width="180" height="106" fill={'url(#' + id + ')'} />
      <circle cx="131" cy="39" r="19" fill="#fff7de" />
      <path d="m0 68 42-28 31 16 21-12 22 7 23-12 41 17v52H0Z" fill={green ? '#54ac94' : '#92acee'} />
      <path
        d="m0 72 24-18 11 6 25-5 36 15 23-9 35-11 26 9v47H0Z"
        fill={green ? '#488478' : '#688bdb'}
      />
      <path d="m0 78 37-7 31 6 19 10 29-16 35-5 29-9v49H0Z" fill={green ? '#246868' : '#3c61b6'} />
      <path d="M0 67q33 7 55 17t51 12l74-18v28H0Z" fill={green ? '#1c4e56' : '#263f86'} />
      <g fill="#fff">
        <circle cx="63" cy="14" r="1" />
        <circle cx="77" cy="30" r=".9" />
        <circle cx="26" cy="24" r="1" />
        <path d="M29 28q14-2 21-7-9 7-21 7" />
      </g>
    </svg>
  )
}
