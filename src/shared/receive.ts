import { safeName, riskyFile } from './files'
import { fileMeta, type FileMeta } from './protocol'

export const receiveList = fileMeta.strict().array().min(1).max(4)
export function permitGroup(name: string) {
  const base = safeName(name)
  return (
    !riskyFile(base) &&
    !/\.(?:inf|ini|sys|drv|cpl|hta|ws|sct|vhdx?|msu|diagcab|cmd|appref-ms|library-ms|search-ms|xll|xlam|dotm|xlsb|gadget|workflow|scpt|service|run|desktop|flatpak|deb|rpm|py|rb|pl|jar|vb|ps1xml|pssc|jse)$/i.test(
      base,
    )
  )
}
export function groupNames(files: readonly Pick<FileMeta, 'name'>[]) {
  const names = new Set<string>()
  return files.map((f) => {
    const base = safeName(f.name)
    if (!permitGroup(base)) throw Error('程序和配置文件需单独核对后接收')
    let candidate = base,
      sequence = 1
    while (names.has(candidate.toUpperCase())) {
      candidate = safeName(String(++sequence) + '-' + base)
    }
    names.add(candidate.toUpperCase())
    return candidate
  })
}
export function sameOffer(a: FileMeta, b: FileMeta) {
  return (
    a.id === b.id &&
    a.name === b.name &&
    a.size === b.size &&
    a.modified === b.modified &&
    a.sample === b.sample
  )
}
export type GroupReservation = {
  directory: string
  items: { id: string; name: string; offset: number }[]
}
