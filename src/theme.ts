import type { CSSProperties } from 'react'

export const palette = [
  ['晴空蓝', '#3988ef'],
  ['薄荷绿', '#109b84'],
  ['薰衣紫', '#8965e6'],
  ['蔷薇粉', '#e6588c'],
  ['日落橙', '#ec733a'],
  ['石墨灰', '#66758a'],
]
export const isHex = (value: string) => /^#[0-9a-f]{6}$/i.test(value)

function luminance(hex: string) {
  const linear = [1, 3, 5].map((i) => {
    const s = parseInt(hex.slice(i, i + 2), 16) / 255
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722
}

// Preserve the chosen fill, with separate readable variants for text and small icons.
export function themeStyle(value: string, dark: boolean) {
  const color = isHex(value) ? value : palette[0][1]
  const light = luminance(color)
  // Linear RGB mixing lets us set a luminance floor in dark mode and a ceiling in light mode.
  function contrast(limit: number) {
    if (dark && light < limit)
      return 'color-mix(in srgb-linear,' + color + ',white ' + (100 * (limit - light)) / (1 - light) + '%)'
    if (!dark && light > limit)
      return 'color-mix(in srgb-linear,' + color + ',black ' + (100 * (light - limit)) / light + '%)'
    return color
  }
  return {
    '--chosen': color,
    '--accent': contrast(dark ? 0.24 : 0.52),
    '--accent-text': contrast(dark ? 0.5 : 0.13),
    '--on-accent': light > 0.26 ? '#0c1421' : 'white',
  } as CSSProperties
}
