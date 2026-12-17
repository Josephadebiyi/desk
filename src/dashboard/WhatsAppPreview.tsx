import { ArrowLeft, Camera, Mic, Paperclip, Phone, Smile, Video } from 'lucide-react'
import { localeOf, useT, type Lang } from '../i18n'

/**
 * The message as a member sees it in WhatsApp on their phone: messages come from ZionDesk's shared business
 * number, so that is the chat they arrive in, with the church name at the start of the text.
 */
export default function WhatsAppPreview({ text, lang, name }: { text: string; lang: Lang; name: string }) {
  const { t } = useT()
  const now = new Date()
  const time = now.toLocaleTimeString(localeOf(lang), { hour: 'numeric', minute: '2-digit' })
  return (
    <figure className="wa-phone" aria-label={t('msg.previewFor', { name })}>
      <div className="wa-screen" lang={lang}>
        <div className="wa-status" aria-hidden="true">
          <span>{time.replace(/\s?[AaPp]\.?\s?[Mm]\.?$/, '')}</span>
          <i className="wa-island" />
          <span className="wa-signal">
            <i />
            <i />
            <i />
            <i />
            <b />
          </span>
        </div>
        <header className="wa-head">
          <ArrowLeft size={20} aria-hidden="true" />
          <img src="/brand/app-icon.png" alt="" />
          <div>
            <b>ZionDesk</b>
            <small>{t('msg.wa.business')}</small>
          </div>
          <Video size={20} aria-hidden="true" />
          <Phone size={18} aria-hidden="true" />
        </header>
        <div className="wa-chat">
          <span className="wa-day">{t('msg.wa.today')}</span>
          {text ? (
            <div className="wa-bubble">
              <p>{text}</p>
              <time>{time}</time>
            </div>
          ) : (
            <p className="wa-empty">{t('msg.previewEmpty')}</p>
          )}
        </div>
        <div className="wa-input" aria-hidden="true">
          <span>
            <Smile size={20} />
            <em>{t('msg.wa.message')}</em>
            <Paperclip size={19} />
            <Camera size={19} />
          </span>
          <i>
            <Mic size={19} />
          </i>
        </div>
      </div>
      <figcaption>{t('msg.previewFor', { name })}</figcaption>
    </figure>
  )
}
