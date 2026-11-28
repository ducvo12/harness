import { useRef } from 'react'
import type { Agent } from '../../../../../../../shared/agent'
import { isLiveRun, type RunSnapshot } from '../../../../../../../shared/run'
import { attachmentAccept, type ChatAttachment } from '../attachments'
import { runLabel } from '../run/RunControls'
import type { useAttachmentPicker } from './useAttachmentPicker'

interface ComposerProps {
  agent: Agent | undefined
  draft: string
  attachments: ChatAttachment[]
  attachmentPicker: ReturnType<typeof useAttachmentPicker>
  onAttachmentsChange: (files: ChatAttachment[]) => void
  loaded: boolean
  submitting: boolean
  run?: RunSnapshot
  onDraftChange: (draft: string) => void
  onSend: () => Promise<void>
  onStop: () => Promise<void>
}

export default function Composer({
  agent, draft, attachments, attachmentPicker, onAttachmentsChange,
  loaded, submitting, run, onDraftChange, onSend, onStop
}: ComposerProps) {
  const fileInput = useRef<HTMLInputElement>(null)
  const attachmentDisabled = !agent || !loaded || submitting || attachmentPicker.reading
  const busy = Boolean(run && isLiveRun(run))
  const stopping = run?.phase === 'stopping'
  const status = run && busy ? runLabel(run) : 'Enter to send · Shift + Enter for a new line'

  return (
    <form
      className={`composer ${busy ? 'generating' : ''}`}
      onSubmit={event => {
        event.preventDefault()
        if (!attachmentPicker.reading) void onSend()
      }}
    >
      <div className="composer-prompt-header" aria-hidden="true">
        <span className="composer-prompt-icon">✦</span>
        <span className="composer-prompt-host">archon:~$</span>
      </div>

      {attachments.length > 0 && (
        <ul className="composer-attachments" aria-label="Draft attachments">
          {attachments.map(file => (
            <li key={file.id} className="composer-attachment" title={file.name}>
              {file.dataUrl && <img src={file.dataUrl} alt="" />}

              <span>
                {file.name}
              </span>

              <button type="button" className="quiet-button" aria-label={`Remove ${file.name}`}
                disabled={attachmentDisabled} onClick={() => onAttachmentsChange(attachments.filter(item => item.id !== file.id))}>
                ×
              </button>
            </li>
          ))}
        </ul>
      )}

      <textarea
        aria-label="Message"
        value={draft}
        disabled={submitting || !agent || !loaded}
        placeholder={`Message ${agent?.name ?? 'your agent'}…`}
        rows={2}
        onChange={event => onDraftChange(event.target.value)}
        onPaste={event => {
          if (attachmentDisabled) return
          const images = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
          if (!images.length) return

          if (!event.clipboardData.getData('text/plain')) event.preventDefault()
          void attachmentPicker.attach(images)
        }}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()

            if (!submitting && !attachmentPicker.reading) {
              void onSend()
            }
          }
        }}
      />

      <input ref={fileInput} type="file" accept={attachmentAccept(window.granite.platform)} multiple hidden disabled={attachmentDisabled}
        onChange={event => {
          const files = Array.from(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
          void attachmentPicker.attach(files)
        }} />

      {attachmentPicker.error && (
        <p className="activity-error" role="alert">
          {attachmentPicker.error}
        </p>
      )}

      <div className="composer-controls">
        <button type="button" className="composer-attach quiet-button" aria-label="Attach files"
          title={window.granite.platform === 'darwin' ? 'Attach PDFs, images, text, or code files' : 'Attach images, text, or code files'}
          disabled={attachmentDisabled}
          onClick={() => fileInput.current?.click()}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>

        <span className="composer-status">
          {attachmentPicker.reading ? 'Reading files…' : status}
        </span>

        <div className="composer-actions">
          {busy && (
            <button
              type="button"
              className="stop-button"
              disabled={stopping}
              onClick={() => void onStop()}
            >
              ■ {stopping ? 'Stopping…' : run?.startedAt === null ? 'Cancel queued' : 'Stop'}
            </button>
          )}

          <button
            type="submit"
            className="send-button"
            aria-label={busy ? 'Send update' : 'Send message'}
            title={busy ? 'Send a message to steer this run' : 'Send message'}
            disabled={attachmentDisabled || (!draft.trim() && !attachments.length)}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 19V5m-6 6 6-6 6 6" />
            </svg>
          </button>
        </div>
      </div>
    </form>
  )
}
