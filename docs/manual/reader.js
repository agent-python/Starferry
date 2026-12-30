'use strict'
const get = (id) => document.getElementById(id)
const find = get('find')
const openMenu = get('open')
const menu = get('index')
const shade = get('shade')
const mobile = matchMedia('(max-width: 820px)')
const dialog = document.querySelector('dialog')
const picture = dialog.querySelector('img')
const zoom = get('scale')
const box = dialog.querySelector('.photo')
const groups = Array.from(document.querySelectorAll('.nav-group'))
const normalize = (s) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[-_.·]/g, '')
const rows = Array.from(menu.querySelectorAll('a')).map((link) => {
  const section = get(link.hash.slice(1))
  return { link, section, full: normalize(section.innerText) }
})
let previous
function scroll() {
  const item =
    rows.filter(({ section }) => section.getBoundingClientRect().top < innerHeight * 0.25).at(-1) ||
    rows[0]
  if (item === previous) return
  if (previous) previous.link.removeAttribute('aria-current')
  item.link.setAttribute('aria-current', 'location')
  previous = item
  const rail = menu.querySelector('nav')
  const pos = item.link.offsetTop
  if (
    !find.value &&
    !mobile.matches &&
    (pos < rail.scrollTop || pos > rail.scrollTop + rail.clientHeight - 45)
  )
    rail.scrollTop = Math.max(0, pos - 55)
}
function filter() {
  const words = normalize(find.value).trim().split(/\s+/u).filter(Boolean)
  let count = 0
  for (const { link, full } of rows) {
    link.hidden = !words.every((word) => full.includes(word))
    if (!link.hidden) count++
  }
  for (const group of groups) group.hidden = !group.querySelector('a:not([hidden])')
  get('results').textContent = !words.length
    ? ''
    : count
      ? '找到 ' + count + ' 个章节'
      : '没有相关章节，换个关键词试试'
  menu.querySelector('nav').scrollTop = 0
}
function drawer(show) {
  menu.classList.toggle('show', show)
  shade.hidden = !show
  openMenu.setAttribute('aria-expanded', String(show))
  document.body.classList.toggle('drawer', show)
  document.querySelector('main').inert = show
}
function choose(link) {
  if (!link) return
  drawer(false)
  const target = get(link.hash.slice(1))
  target.focus({ preventScroll: true })
  target.scrollIntoView({ block: 'start' })
  scroll()
}
function setZoom(actual) {
  box.classList.toggle('actual', actual)
  zoom.textContent = actual ? '适应窗口' : '原始大小'
  box.scrollTo(0, 0)
}
for (const button of document.querySelectorAll('.screen')) {
  button.addEventListener('click', () => {
    const image = button.querySelector('img')
    picture.src = image.src
    picture.alt = image.alt
    get('caption').textContent = image.alt
    setZoom(false)
    dialog.showModal()
  })
}
get('close').onclick = () => dialog.close()
zoom.onclick = () => setZoom(!box.classList.contains('actual'))
picture.onclick = zoom.onclick
dialog.addEventListener('close', () => picture.removeAttribute('src'))
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) dialog.close()
})
openMenu.onclick = () => {
  drawer(!menu.classList.contains('show'))
  if (menu.classList.contains('show')) find.focus()
}
shade.onclick = () => {
  drawer(false)
  openMenu.focus()
}
get('print').onclick = () => {
  drawer(false)
  window.print()
}
mobile.addEventListener('change', () => drawer(false))
for (const link of document.querySelectorAll('a[href^="#"]'))
  link.addEventListener('click', () => {
    if (link.hash !== '#content') choose(link)
  })
find.addEventListener('input', filter)
find.addEventListener('keydown', (e) => {
  if (e.isComposing) return
  if (e.key === 'Enter') {
    const first = rows.find((r) => !r.link.hidden)
    if (first) first.link.click()
  }
})
document.addEventListener('keydown', (e) => {
  if (dialog.open || e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return
  if (e.key === '/' && document.activeElement !== find) {
    e.preventDefault()
    if (mobile.matches) drawer(true)
    find.focus()
    find.select()
  } else if (e.key === 'Escape') {
    if (find.value) {
      find.value = ''
      filter()
      find.focus()
    } else if (mobile.matches && menu.classList.contains('show')) {
      drawer(false)
      openMenu.focus()
    } else find.blur()
  }
})
window.addEventListener('scroll', scroll, { passive: true })
window.addEventListener('resize', scroll)
scroll()
