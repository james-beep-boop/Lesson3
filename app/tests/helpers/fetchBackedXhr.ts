/**
 * An XMLHttpRequest that hands each request to the global `fetch`, so a spec that stubs `fetch`
 * also serves the upload form's check, which goes by XMLHttpRequest to show its upload percentage.
 * `upload.onprogress` fires only when a spec calls `progress`.
 */
export class FetchBackedXhr {
  static last: FetchBackedXhr | undefined
  upload: {
    onprogress:
      ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null
    onload: (() => void) | null
  } = { onprogress: null, onload: null }
  status = 0
  responseText = ''
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  private method = ''
  private url = ''

  open(method: string, url: string) {
    this.method = method
    this.url = url
  }

  send(body: FormData) {
    FetchBackedXhr.last = this
    fetch(this.url, { method: this.method, body }).then(
      async (response) => {
        this.status = response.status
        this.responseText = await response.text()
        this.onload?.()
      },
      () => this.onerror?.(),
    )
  }

  progress(loaded: number, total: number) {
    this.upload.onprogress?.({ lengthComputable: true, loaded, total })
    if (loaded === total) this.upload.onload?.()
  }
}
