import { forwardRef } from 'react'
import type { IconComponent, IconProps } from './ph/createIcon'

export const Sun: IconComponent = forwardRef<SVGSVGElement, IconProps>(function Sun(
  { size = 15, color = 'currentColor', weight: _weight, ...rest },
  ref,
) {
  void _weight
  return (
    <svg
      ref={ref}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
    </svg>
  )
})

export const Moon: IconComponent = forwardRef<SVGSVGElement, IconProps>(function Moon(
  { size = 15, color = 'currentColor', weight: _weight, ...rest },
  ref,
) {
  void _weight
  return (
    <svg
      ref={ref}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...rest}
    >
      <path d="M20.9 13.3A9 9 0 0 1 10.7 3.1 9 9 0 1 0 20.9 13.3Z" />
    </svg>
  )
})
