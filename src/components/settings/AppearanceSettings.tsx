import clsx from 'clsx'
import { useActivePalette } from '../../app/theme.js'
import { useEffect, useState } from 'react'
import {
  findSourceHanSerif,
  hasNativeFontLibrary,
  installSourceHanSerif,
  removeSourceHanSerif,
  sourceHanSerif,
} from '../../services/fonts.js'
import { setLocale, setThemePreference, useSettings } from '../../services/settings.js'
import { Button } from '../base/Button.js'
import { Select } from '../base/Select.js'
import { setAppearance, useAppearance, v2Themes } from './appearanceState.js'
import sStyles from './Settings.module.css'
import styles from './AppearanceSettings.module.css'

const copy = {
  'zh-CN': {
    themeCardTitle: '主题与纸感',
    themeCardDesc: '浅色与深色配色，选择后即时应用到界面与代码区',
    followSystem: '跟随系统浅深色',
    typographyTitle: '字体与排版',
    typographyDesc: '可分别配置界面字体、长文阅读字体、代码字体与正文字号',
    uiFont: '界面字体',
    chatFont: '正文字体',
    codeFont: '代码字体',
    chatSize: '正文字号',
    locale: '界面语言',
    system: '跟随系统',
    sans: '无衬线',
    serif: '衬线体',
    monospace: '等宽字体',
    courier: 'Courier New',
    plex: 'IBM Plex Mono',
    sourceHan: '思源宋体 (Source Han Serif)',
    fontPackTitle: '离线字体包',
    fontCoverage: '简体中文及拉丁字符 · 适合长篇论文与讲义阅读',
    fontLicense: '授权许可',
    installFont: '下载离线字体包',
    removeFont: '移除字体包',
    fontPending: '处理中…',
    fontError: '字体操作失败，请检查网络或本地存储后重试。',
    previewTitle: '长文与引用实时预览',
    previewBody:
      '当注意力头维度 d_k 增大时，点积方差按比例放大，引入 1/√d_k 缩放可保持梯度稳定（Vaswani et al., p. 4）。',
  },
  'en-US': {
    themeCardTitle: 'Themes & Paper Palette',
    themeCardDesc: 'Light and dark palettes apply immediately to the interface and code blocks',
    followSystem: 'Follow OS light/dark',
    typographyTitle: 'Typography & Scale',
    typographyDesc: 'Configure interface, reading prose, code monospace fonts and reading scale independently',
    uiFont: 'Interface font',
    chatFont: 'Reading font',
    codeFont: 'Code font',
    chatSize: 'Reading size',
    locale: 'Language',
    system: 'System default',
    sans: 'Sans serif',
    serif: 'Serif',
    monospace: 'Monospace',
    courier: 'Courier New',
    plex: 'IBM Plex Mono',
    sourceHan: 'Source Han Serif',
    fontPackTitle: 'Offline Font Pack',
    fontCoverage: 'Simplified Chinese & Latin · tailored for long-form papers',
    fontLicense: 'License',
    installFont: 'Download font pack',
    removeFont: 'Remove font pack',
    fontPending: 'Working…',
    fontError: 'Font operation failed. Check network or local storage and try again.',
    previewTitle: 'Live Typography Preview',
    previewBody:
      'Scaling dot-product attention by 1/√d_k prevents softmax saturation as head dimensionality grows (Vaswani et al., p. 4).',
  },
}

export function AppearanceSettings() {
  const locale = useSettings((state) => state.locale)
  const themePreference = useSettings((state) => state.themePreference)
  const zh = locale === 'zh-CN'
  const labels = copy[locale]
  const palette = useActivePalette()
  const { uiFont, chatFont, codeFont, chatSize } = useAppearance()
  const available = hasNativeFontLibrary()
  const [installed, setInstalled] = useState(false)
  const [working, setWorking] = useState(available)
  const [fontError, setFontError] = useState(false)

  const textValues: (typeof uiFont)[] = ['system', 'sans', 'serif']
  if (installed || uiFont === 'sourceHan' || chatFont === 'sourceHan') {
    textValues.push('sourceHan')
  }
  const textOptions = textValues.map((value) => ({
    value,
    label: labels[value],
  }))

  useEffect(() => {
    if (!available) {return}
    let current = true
    void findSourceHanSerif()
      .then(
        (font) => {
          if (current) {setInstalled(Boolean(font))}
        },
        () => {
          if (current) {setFontError(true)}
        }
      )
      .finally(() => {
        if (current) {setWorking(false)}
      })
    return () => {
      current = false
    }
  }, [available])

  const updateFont = async () => {
    setFontError(false)
    setWorking(true)
    try {
      if (installed) {
        await removeSourceHanSerif()
        setInstalled(false)
        const current = useAppearance.getState()
        setAppearance({
          uiFont: current.uiFont === 'sourceHan' ? 'system' : current.uiFont,
          chatFont: current.chatFont === 'sourceHan' ? 'system' : current.chatFont,
        })
      } else {
        await installSourceHanSerif()
        setInstalled(true)
      }
    } catch {
      setFontError(true)
    } finally {
      setWorking(false)
    }
  }

  return (
    <div className={styles.wrap}>
      <div className={sStyles.sCard}>
        <div className={clsx(sStyles.sCardHead, styles.themeHeader)}>
          <div>
            <h4 className={sStyles.sCardTitle}>{labels.themeCardTitle}</h4>
            <p className={sStyles.sCardDesc}>{labels.themeCardDesc}</p>
          </div>
          <Button
            size="s"
            variant={themePreference === 'system' ? 'primary' : 'outlined'}
            onClick={() => setThemePreference('system')}
          >
            {labels.followSystem}
          </Button>
        </div>

        <div className={styles.themeGrid} role="radiogroup" aria-label={labels.themeCardTitle}>
          {v2Themes.map((item) => {
            const active = palette === item.id
            const [railBg, canvasBg, inkColor, accentColor] = item.sw
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={clsx(styles.themeSwatch, active && styles.themeSwatchActive)}
                onClick={() => setAppearance({ palette: item.id })}
              >
                <div className={styles.themeMini}>
                  <div className={styles.themeMiniRail} style={{ background: railBg }}>
                    <span className={styles.themeMiniBar} style={{ background: inkColor }} />
                    <span
                      className={styles.themeMiniBar}
                      style={{ background: inkColor, width: '70%' }}
                    />
                  </div>
                  <div className={styles.themeMiniCanvas} style={{ background: canvasBg }}>
                    <div className={styles.themeMiniLines}>
                      <span className={styles.themeMiniLine} style={{ background: inkColor }} />
                      <span
                        className={styles.themeMiniLine}
                        style={{ background: inkColor, width: '76%' }}
                      />
                    </div>
                    <span className={styles.themeMiniAccent} style={{ background: accentColor }} />
                  </div>
                </div>
                <div className={styles.themeMeta}>
                  {(zh ? item.nameZh : item.nameEn).split(/\s*·\s*/).map((part, index) => (
                    <span className={index ? styles.themeBadge : undefined} key={part}>{part}</span>
                  ))}
                </div>
              </button>
            )
          })}
        </div>
      </div>

      <div className={sStyles.sCard}>
        <div className={sStyles.sCardHead}>
          <div>
            <h4 className={sStyles.sCardTitle}>{labels.typographyTitle}</h4>
            <p className={sStyles.sCardDesc}>{labels.typographyDesc}</p>
          </div>
        </div>

        <div className={sStyles.sGrid3}>
          <div className={sStyles.sField}>
            <span className={sStyles.sFieldLabel}>{labels.uiFont}</span>
            <Select
              ariaLabel={labels.uiFont}
              value={uiFont}
              options={textOptions}
              onChange={(value) => setAppearance({ uiFont: value })}
            />
          </div>
          <div className={sStyles.sField}>
            <span className={sStyles.sFieldLabel}>{labels.chatFont}</span>
            <Select
              ariaLabel={labels.chatFont}
              value={chatFont}
              options={textOptions}
              onChange={(value) => setAppearance({ chatFont: value })}
            />
          </div>
          <div className={sStyles.sField}>
            <span className={sStyles.sFieldLabel}>{labels.codeFont}</span>
            <Select
              ariaLabel={labels.codeFont}
              value={codeFont}
              options={(['system', 'plex', 'monospace', 'courier'] as const).map((value) => ({
                value,
                label: labels[value],
              }))}
              onChange={(value) => setAppearance({ codeFont: value })}
            />
          </div>
        </div>

        <div className={sStyles.sRow}>
          <div className={sStyles.sRowText}>
            <div className={sStyles.sLabel}>{labels.chatSize}</div>
          </div>
          <div className={styles.rangeWrap}>
            <input
              type="range"
              min="12"
              max="22"
              step="0.5"
              aria-label={labels.chatSize}
              value={chatSize}
              onChange={(event) => setAppearance({ chatSize: event.target.valueAsNumber })}
            />
            <output className={styles.rangeValue}>{chatSize} px</output>
          </div>
        </div>

        <div className={sStyles.sRow}>
          <div className={sStyles.sRowText}>
            <div className={sStyles.sLabel}>{labels.locale}</div>
          </div>
          <Select
            ariaLabel={labels.locale}
            value={locale}
            options={[
              { value: 'zh-CN', label: '简体中文', lang: 'zh-CN' },
              { value: 'en-US', label: 'English', lang: 'en' },
            ]}
            onChange={setLocale}
          />
        </div>

        <div className={styles.typePreview}>
          <div className={styles.typePreviewTitle}>{labels.previewTitle}</div>
          <p className={styles.typePreviewBody}>{labels.previewBody}</p>
          <code className={styles.typePreviewCode}>const scale = 1 / Math.sqrt(d_k) // 24.5%</code>
        </div>
      </div>

      {available ? (
        <div className={sStyles.sCard}>
          <div className={sStyles.sRow}>
            <div className={sStyles.sRowText}>
              <div className={sStyles.sLabel}>{labels.sourceHan}</div>
              <div className={sStyles.sDesc}>
                {labels.fontCoverage} · {sourceHanSerif.version} ·{' '}
                {(sourceHanSerif.maxBytes / 1_000_000).toFixed(1)} MB
              </div>
            </div>
            <Button
              size="s"
              variant="outlined"
              disabled={working}
              onClick={() => void updateFont()}
            >
              {working ? labels.fontPending : installed ? labels.removeFont : labels.installFont}
            </Button>
          </div>
          {fontError ? (
            <div role="alert" className={sStyles.error}>
              {labels.fontError}
            </div>
          ) : null}
          <div className={styles.licenseRow}>
            <a
              className={styles.licenseLink}
              href={new URL('../../assets/fonts/Source-Han-Serif-OFL.txt', import.meta.url).href}
              download="Source-Han-Serif-OFL.txt"
            >
              Source Han Serif · {labels.fontLicense}
            </a>
            <a
              className={styles.licenseLink}
              href={new URL('../../assets/fonts/IBM-Plex-OFL.txt', import.meta.url).href}
              download="IBM-Plex-OFL.txt"
            >
              IBM Plex Mono · {labels.fontLicense}
            </a>
          </div>
        </div>
      ) : (
        <div className={styles.licenseRow}>
          <a
            className={styles.licenseLink}
            href={new URL('../../assets/fonts/IBM-Plex-OFL.txt', import.meta.url).href}
            download="IBM-Plex-OFL.txt"
          >
            IBM Plex Mono · {labels.fontLicense}
          </a>
        </div>
      )}
    </div>
  )
}
