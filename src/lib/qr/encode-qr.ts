interface VersionSpec {
  version: number
  totalCodewords: number
  ecPerBlock: number
  g1Blocks: number
  g1Data: number
  g2Blocks: number
  g2Data: number
  alignments: number[]
}

// ISO/IEC 18004 Versions 1..20 at Error Correction Level M (up to 666 bytes capacity)
const VERSION_SPECS: VersionSpec[] = [
  { version: 1, totalCodewords: 26, ecPerBlock: 10, g1Blocks: 1, g1Data: 16, g2Blocks: 0, g2Data: 0, alignments: [] },
  { version: 2, totalCodewords: 44, ecPerBlock: 16, g1Blocks: 1, g1Data: 28, g2Blocks: 0, g2Data: 0, alignments: [6, 18] },
  { version: 3, totalCodewords: 70, ecPerBlock: 26, g1Blocks: 1, g1Data: 44, g2Blocks: 0, g2Data: 0, alignments: [6, 22] },
  { version: 4, totalCodewords: 100, ecPerBlock: 18, g1Blocks: 2, g1Data: 32, g2Blocks: 0, g2Data: 0, alignments: [6, 26] },
  { version: 5, totalCodewords: 134, ecPerBlock: 24, g1Blocks: 2, g1Data: 43, g2Blocks: 0, g2Data: 0, alignments: [6, 30] },
  { version: 6, totalCodewords: 172, ecPerBlock: 16, g1Blocks: 4, g1Data: 27, g2Blocks: 0, g2Data: 0, alignments: [6, 34] },
  { version: 7, totalCodewords: 196, ecPerBlock: 18, g1Blocks: 4, g1Data: 31, g2Blocks: 0, g2Data: 0, alignments: [6, 22, 38] },
  { version: 8, totalCodewords: 242, ecPerBlock: 22, g1Blocks: 2, g1Data: 38, g2Blocks: 2, g2Data: 39, alignments: [6, 24, 42] },
  { version: 9, totalCodewords: 292, ecPerBlock: 22, g1Blocks: 3, g1Data: 36, g2Blocks: 2, g2Data: 37, alignments: [6, 26, 46] },
  { version: 10, totalCodewords: 346, ecPerBlock: 26, g1Blocks: 4, g1Data: 43, g2Blocks: 1, g2Data: 44, alignments: [6, 28, 50] },
  { version: 11, totalCodewords: 404, ecPerBlock: 30, g1Blocks: 1, g1Data: 50, g2Blocks: 4, g2Data: 51, alignments: [6, 30, 54] },
  { version: 12, totalCodewords: 466, ecPerBlock: 22, g1Blocks: 6, g1Data: 36, g2Blocks: 2, g2Data: 37, alignments: [6, 32, 58] },
  { version: 13, totalCodewords: 532, ecPerBlock: 22, g1Blocks: 8, g1Data: 37, g2Blocks: 1, g2Data: 38, alignments: [6, 34, 62] },
  { version: 14, totalCodewords: 581, ecPerBlock: 24, g1Blocks: 4, g1Data: 40, g2Blocks: 5, g2Data: 41, alignments: [6, 26, 46, 66] },
  { version: 15, totalCodewords: 655, ecPerBlock: 24, g1Blocks: 5, g1Data: 41, g2Blocks: 5, g2Data: 42, alignments: [6, 26, 48, 70] },
  { version: 16, totalCodewords: 733, ecPerBlock: 28, g1Blocks: 7, g1Data: 45, g2Blocks: 3, g2Data: 46, alignments: [6, 26, 50, 74] },
  { version: 17, totalCodewords: 815, ecPerBlock: 28, g1Blocks: 10, g1Data: 46, g2Blocks: 1, g2Data: 47, alignments: [6, 30, 54, 78] },
  { version: 18, totalCodewords: 901, ecPerBlock: 26, g1Blocks: 9, g1Data: 43, g2Blocks: 4, g2Data: 44, alignments: [6, 30, 56, 82] },
  { version: 19, totalCodewords: 991, ecPerBlock: 26, g1Blocks: 3, g1Data: 44, g2Blocks: 11, g2Data: 45, alignments: [6, 30, 58, 86] },
  { version: 20, totalCodewords: 1085, ecPerBlock: 26, g1Blocks: 3, g1Data: 41, g2Blocks: 13, g2Data: 42, alignments: [6, 34, 62, 90] },
]

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)
{
  let val = 1
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = val
    GF_LOG[val] = i
    val <<= 1
    if (val & 0x100) val ^= 0x11d
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function computeRsGenerator(degree: number): number[] {
  let poly = [1]
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0)
    const factor = GF_EXP[i]
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j]
      next[j + 1] ^= gfMul(poly[j], factor)
    }
    poly = next
  }
  return poly
}

function computeRsRemainder(data: number[], ecCount: number): number[] {
  const gen = computeRsGenerator(ecCount)
  const buf = [...data, ...new Array<number>(ecCount).fill(0)]
  for (let i = 0; i < data.length; i += 1) {
    const factor = buf[i]
    if (factor === 0) continue
    for (let j = 0; j < gen.length; j += 1) {
      buf[i + j] ^= gfMul(gen[j], factor)
    }
  }
  return buf.slice(data.length)
}

function pushBits(bits: number[], value: number, width: number) {
  for (let i = width - 1; i >= 0; i -= 1) {
    bits.push((value >>> i) & 1)
  }
}

function selectVersionAndBuildCodewords(bytes: Uint8Array): { spec: VersionSpec; codewords: number[] } {
  for (const spec of VERSION_SPECS) {
    const dataCodewords = spec.g1Blocks * spec.g1Data + spec.g2Blocks * spec.g2Data
    const countBits = spec.version <= 9 ? 8 : 16
    const totalBitsNeeded = 4 + countBits + bytes.length * 8
    if (totalBitsNeeded <= dataCodewords * 8) {
      const bits: number[] = []
      pushBits(bits, 0b0100, 4) // Byte mode
      pushBits(bits, bytes.length, countBits)
      for (const b of bytes) pushBits(bits, b, 8)
      const terminatorLen = Math.min(4, dataCodewords * 8 - bits.length)
      for (let i = 0; i < terminatorLen; i += 1) bits.push(0)
      while (bits.length % 8 !== 0) bits.push(0)

      const dataBytes: number[] = []
      for (let i = 0; i < bits.length; i += 8) {
        let byte = 0
        for (let b = 0; b < 8; b += 1) byte = (byte << 1) | bits[i + b]
        dataBytes.push(byte)
      }
      let padIdx = 0
      while (dataBytes.length < dataCodewords) {
        dataBytes.push(padIdx % 2 === 0 ? 0xec : 0x11)
        padIdx += 1
      }

      const dataBlocks: number[][] = []
      const ecBlocks: number[][] = []
      let offset = 0
      for (let i = 0; i < spec.g1Blocks; i += 1) {
        const block = dataBytes.slice(offset, offset + spec.g1Data)
        offset += spec.g1Data
        dataBlocks.push(block)
        ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock))
      }
      for (let i = 0; i < spec.g2Blocks; i += 1) {
        const block = dataBytes.slice(offset, offset + spec.g2Data)
        offset += spec.g2Data
        dataBlocks.push(block)
        ecBlocks.push(computeRsRemainder(block, spec.ecPerBlock))
      }

      const interleaved: number[] = []
      const maxDataLen = Math.max(spec.g1Data, spec.g2Data)
      for (let col = 0; col < maxDataLen; col += 1) {
        for (const block of dataBlocks) {
          if (col < block.length) interleaved.push(block[col])
        }
      }
      for (let col = 0; col < spec.ecPerBlock; col += 1) {
        for (const ec of ecBlocks) {
          interleaved.push(ec[col])
        }
      }

      return { spec, codewords: interleaved }
    }
  }
  throw new Error('QR payload exceeds supported Version 20 capacity')
}

function bchFormatBits(mask: number): number {
  const data = (0b00 << 3) | (mask & 0x7) // ECC Level M = 00
  let rem = data << 10
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10)
    }
  }
  return ((data << 10) | rem) ^ 0x5412
}

function bchVersionBits(version: number): number {
  let rem = version << 12
  for (let i = 17; i >= 12; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x1f25 << (i - 12)
    }
  }
  return (version << 12) | rem
}

function buildMatrixForMask(spec: VersionSpec, codewords: number[], mask: number): boolean[][] {
  const size = spec.version * 4 + 17
  const modules: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))
  const isFixed: boolean[][] = Array.from({ length: size }, () => new Array<boolean>(size).fill(false))

  const setFixed = (r: number, c: number, val: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return
    modules[r][c] = val
    isFixed[r][c] = true
  }

  const placeFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr
        const c = left + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6
        const isDark =
          inBox
          && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4))
        setFixed(r, c, isDark)
      }
    }
  }

  placeFinder(0, 0)
  placeFinder(0, size - 7)
  placeFinder(size - 7, 0)

  for (let i = 8; i < size - 8; i += 1) {
    setFixed(6, i, i % 2 === 0)
    setFixed(i, 6, i % 2 === 0)
  }

  for (const ar of spec.alignments) {
    for (const ac of spec.alignments) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) {
        continue
      }
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const isDark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1
          setFixed(ar + dr, ac + dc, isDark)
        }
      }
    }
  }

  // Dark module
  setFixed(4 * spec.version + 9, 8, true)

  // Format information reserved slots (filled cleanly right below)
  const format = bchFormatBits(mask)
  for (let i = 0; i < 15; i += 1) {
    const bit = Boolean((format >>> i) & 1)
    if (i < 6) setFixed(i, 8, bit)
    else if (i < 8) setFixed(i + 1, 8, bit)
    else setFixed(size - 15 + i, 8, bit)

    if (i < 8) setFixed(8, size - 1 - i, bit)
    else if (i < 9) setFixed(8, 15 - i, bit)
    else setFixed(8, 14 - i, bit)
  }

  if (spec.version >= 7) {
    const verBits = bchVersionBits(spec.version)
    for (let i = 0; i < 18; i += 1) {
      const bit = Boolean((verBits >>> i) & 1)
      const r = Math.floor(i / 3)
      const c = size - 11 + (i % 3)
      setFixed(r, c, bit)
      setFixed(c, r, bit)
    }
  }

  // Place data + EC bits in standard upward/downward zigzag
  let bitIndex = 0
  const totalBits = codewords.length * 8
  let upward = true
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let step = 0; step < size; step += 1) {
      const r = upward ? size - 1 - step : step
      for (const dc of [0, -1]) {
        const c = right + dc
        if (isFixed[r][c]) continue
        let bit = false
        if (bitIndex < totalBits) {
          const byteVal = codewords[bitIndex >>> 3]
          bit = Boolean((byteVal >>> (7 - (bitIndex & 7))) & 1)
          bitIndex += 1
        }
        const masked = (() => {
          switch (mask) {
            case 0: return (r + c) % 2 === 0
            case 1: return r % 2 === 0
            case 2: return c % 3 === 0
            case 3: return (r + c) % 3 === 0
            case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0
            case 5: return ((r * c) % 2) + ((r * c) % 3) === 0
            case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0
            default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
          }
        })()
        modules[r][c] = masked ? !bit : bit
      }
    }
    upward = !upward
  }

  return modules
}

function penaltyScore(modules: boolean[][]): number {
  const n = modules.length
  let score = 0

  for (let r = 0; r < n; r += 1) {
    let runColor = modules[r][0]
    let runLen = 1
    for (let c = 1; c < n; c += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5)
        runColor = modules[r][c]
        runLen = 1
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5)
  }

  for (let c = 0; c < n; c += 1) {
    let runColor = modules[0][c]
    let runLen = 1
    for (let r = 1; r < n; r += 1) {
      if (modules[r][c] === runColor) {
        runLen += 1
      } else {
        if (runLen >= 5) score += 3 + (runLen - 5)
        runColor = modules[r][c]
        runLen = 1
      }
    }
    if (runLen >= 5) score += 3 + (runLen - 5)
  }

  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const m = modules[r][c]
      if (m === modules[r][c + 1] && m === modules[r + 1][c] && m === modules[r + 1][c + 1]) {
        score += 3
      }
    }
  }

  return score
}

export function encodeQrMatrix(text: string): { version: number; size: number; modules: boolean[][] } {
  const bytes = new TextEncoder().encode(text)
  const { spec, codewords } = selectVersionAndBuildCodewords(bytes)

  let bestMask = 0
  let bestModules = buildMatrixForMask(spec, codewords, 0)
  let bestScore = penaltyScore(bestModules)

  for (let mask = 1; mask < 8; mask += 1) {
    const candidate = buildMatrixForMask(spec, codewords, mask)
    const s = penaltyScore(candidate)
    if (s < bestScore) {
      bestScore = s
      bestMask = mask
      bestModules = candidate
    }
  }

  void bestMask
  return {
    version: spec.version,
    size: bestModules.length,
    modules: bestModules,
  }
}

export function renderQrToCanvas(
  canvas: HTMLCanvasElement,
  value: string,
  pixelSize: number,
  options?: { quietModules?: number; fg?: string; bg?: string },
) {
  const { size, modules } = encodeQrMatrix(value)
  const quiet = options?.quietModules ?? 4
  const totalModules = size + quiet * 2
  const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1
  const scaledSize = Math.round(pixelSize * dpr)
  const cell = scaledSize / totalModules

  canvas.width = scaledSize
  canvas.height = scaledSize
  canvas.style.width = `${pixelSize}px`
  canvas.style.height = `${pixelSize}px`

  const ctx = canvas.getContext('2d')
  if (!ctx) return

  ctx.fillStyle = options?.bg || '#FFFFFF'
  ctx.fillRect(0, 0, scaledSize, scaledSize)
  ctx.fillStyle = options?.fg || '#000000'

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (!modules[r][c]) continue
      const x = Math.floor((c + quiet) * cell)
      const y = Math.floor((r + quiet) * cell)
      const w = Math.ceil((c + quiet + 1) * cell) - x
      const h = Math.ceil((r + quiet + 1) * cell) - y
      ctx.fillRect(x, y, w, h)
    }
  }
}
