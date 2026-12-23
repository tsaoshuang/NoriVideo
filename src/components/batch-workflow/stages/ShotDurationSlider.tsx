'use client'

import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { clampShotDurationForCapabilities, isDiscreteDurationOptions } from './video-model-helpers'

export interface ShotDurationSliderProps {
  value: number
  min: number
  max: number
  allowedDurations?: readonly number[] | null
  disabled?: boolean
  ariaLabel: string
  testId?: string
  dataExpertOnly?: boolean
  compact?: boolean
  onChange: (nextSec: number) => void
}

export function ShotDurationSlider({
  value,
  min,
  max,
  allowedDurations,
  disabled = false,
  ariaLabel,
  testId,
  dataExpertOnly,
  compact = false,
  onChange,
}: ShotDurationSliderProps) {
  const safeMin = Math.max(1, Math.round(Number.isFinite(min) ? min : 4))
  const safeMax = Math.max(safeMin, Math.round(Number.isFinite(max) ? max : safeMin))
  const bounds = useMemo(() => ({ min: safeMin, max: safeMax }), [safeMax, safeMin])

  const validAllowed = useMemo(() => {
    if (!allowedDurations || allowedDurations.length === 0) return [] as number[]
    return Array.from(
      new Set(
        allowedDurations
          .map((item) => Math.round(Number(item)))
          .filter((item) => Number.isFinite(item) && item >= safeMin && item <= safeMax),
      ),
    ).sort((a, b) => a - b)
  }, [allowedDurations, safeMax, safeMin])

  const discrete = useMemo(
    () => validAllowed.length > 0 && isDiscreteDurationOptions(validAllowed),
    [validAllowed],
  )
  const isFixed = safeMin === safeMax || (discrete && validAllowed.length === 1)

  const numericValue = Number.isFinite(value) && value > 0 ? Math.round(value) : safeMin
  const outOfRange = Number.isFinite(value) && (
    value < safeMin
    || value > safeMax
    || (discrete && !validAllowed.includes(Math.round(value)))
  )
  const outOfRangeTag = value > safeMax ? '超上限' : '不兼容'

  const [focused, setFocused] = useState(false)
  const [inputText, setInputText] = useState<string>(String(numericValue))

  useEffect(() => {
    if (!focused) {
      setInputText(String(numericValue))
    }
  }, [focused, numericValue])

  const rangeLabel = discrete
    ? validAllowed.map((sec) => `${sec}s`).join('/')
    : `${safeMin}–${safeMax}s`

  const titleText = outOfRange
    ? `当前镜头 ${numericValue}s 超出当前模型支持范围（${rangeLabel}），拖动滑块或输入调整`
    : isFixed
      ? `当前视频模型仅支持固定时长 ${safeMin}s`
      : `拖动滑块或输入调整镜头时长（当前模型支持 ${rangeLabel}）`

  const clampedNumeric = clampShotDurationForCapabilities(
    numericValue,
    bounds,
    discrete ? validAllowed : null,
  )

  const discreteIndex = useMemo(() => {
    if (!discrete || validAllowed.length === 0) return 0
    const exactIdx = validAllowed.indexOf(clampedNumeric)
    return exactIdx >= 0 ? exactIdx : 0
  }, [clampedNumeric, discrete, validAllowed])

  const sliderMin = discrete ? 0 : safeMin
  const sliderMax = discrete ? Math.max(0, validAllowed.length - 1) : safeMax
  const sliderVal = discrete ? discreteIndex : clampedNumeric
  const fillPercent = sliderMax > sliderMin
    ? Math.max(0, Math.min(100, ((sliderVal - sliderMin) / (sliderMax - sliderMin)) * 100))
    : 100

  const handleSliderChange = (rawSliderValue: number) => {
    if (disabled || isFixed) return
    if (discrete) {
      const idx = Math.max(0, Math.min(validAllowed.length - 1, Math.round(rawSliderValue)))
      const picked = validAllowed[idx]
      if (picked !== undefined && picked !== value) onChange(picked)
      return
    }
    const nextSec = clampShotDurationForCapabilities(rawSliderValue, bounds, null)
    if (nextSec !== value) onChange(nextSec)
  }

  const commitNumberInput = () => {
    setFocused(false)
    if (disabled) {
      setInputText(String(numericValue))
      return
    }
    const trimmed = inputText.trim()
    if (!trimmed) {
      setInputText(String(numericValue))
      return
    }
    const parsed = Number(trimmed)
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setInputText(String(numericValue))
      return
    }
    const nextSec = clampShotDurationForCapabilities(parsed, bounds, discrete ? validAllowed : null)
    setInputText(String(nextSec))
    if (nextSec !== value) onChange(nextSec)
  }

  const rangeStyle = {
    '--wf-slider-pct': `${fillPercent}%`,
  } as CSSProperties

  return (
    <div
      data-expert-only={dataExpertOnly || undefined}
      data-testid={testId ? `${testId}-wrap` : undefined}
      className={`wf-shot-duration-slider${compact ? ' is-compact' : ''}${outOfRange ? ' is-out-of-range' : ''}${disabled ? ' is-disabled' : ''}`}
      title={titleText}
      onClick={(e) => e.stopPropagation()}
    >
      <input
        type="range"
        className="wf-shot-duration-range"
        style={rangeStyle}
        min={sliderMin}
        max={sliderMax}
        step={1}
        value={sliderVal}
        disabled={disabled || isFixed}
        aria-label={ariaLabel}
        aria-valuemin={safeMin}
        aria-valuemax={safeMax}
        aria-valuenow={numericValue}
        aria-valuetext={`${numericValue}s`}
        aria-invalid={outOfRange || undefined}
        data-testid={testId}
        data-min-sec={safeMin}
        data-max-sec={safeMax}
        onChange={(e) => handleSliderChange(Number(e.target.value))}
      />
      <div className="wf-shot-duration-value">
        <input
          type="number"
          inputMode="numeric"
          className="wf-shot-duration-input wf-num"
          min={safeMin}
          max={safeMax}
          step={1}
          disabled={disabled || isFixed}
          aria-label={`${ariaLabel}数值`}
          aria-invalid={outOfRange || undefined}
          data-testid={testId ? `${testId}-input` : undefined}
          value={inputText}
          onFocus={(e) => {
            setFocused(true)
            e.currentTarget.select()
          }}
          onChange={(e) => {
            const raw = e.target.value
            setInputText(raw)
            const parsed = Number(raw)
            if (Number.isInteger(parsed) && parsed >= safeMin && parsed <= safeMax) {
              if (!discrete || validAllowed.includes(parsed)) {
                if (parsed !== value) onChange(parsed)
              }
            }
          }}
          onBlur={commitNumberInput}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              commitNumberInput()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              setFocused(false)
              setInputText(String(numericValue))
            }
          }}
        />
        <span className="wf-shot-duration-unit" aria-hidden="true">s</span>
      </div>
      {outOfRange ? (
        <span className="wf-shot-duration-warn" data-testid={testId ? `${testId}-warn` : undefined}>
          {outOfRangeTag}
        </span>
      ) : null}
    </div>
  )
}
