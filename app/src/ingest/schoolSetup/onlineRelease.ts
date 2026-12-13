export const TEACHING_MATERIALS_URL = 'https://kenyalessons.org/teaching-materials/'

export type OnlineRelease = {
  id: string
  date: string
  size: number
  sha256: string
  url: string
}

export type OnlineCheck =
  | { state: 'available'; release: OnlineRelease }
  | { state: 'offline' | 'unavailable'; message: string; release?: OnlineRelease }
