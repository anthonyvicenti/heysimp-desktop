export function isPortrait(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 420000
    && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]+=*$/.test(value)
}

export interface AvatarChoice {
  id: string
  label: string
}
