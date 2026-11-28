;(() => {
  'use strict'
  const $ = (s) => document.querySelector(s)
  const $$ = (s) => [...document.querySelectorAll(s)]
  const root = document.documentElement
  const reduce = matchMedia('(prefers-reduced-motion: reduce)')
  const dark = matchMedia('(prefers-color-scheme: dark)')
  const mode = $('.mode')
  let preference
  try {
    preference = localStorage.getItem('professor-showcase-theme')
  } catch {
    /* private browsing */
  }
  function theme() {
    const isDark = preference ? preference === 'dark' : dark.matches
    root.dataset.theme = isDark ? 'dark' : 'light'
    const label = isDark ? '切换浅色主题' : '切换深色主题'
    mode.setAttribute('aria-label', label)
    mode.title = label
    mode.querySelector('use').setAttribute('href', isDark ? '#i-sun' : '#i-moon')
    $('meta[name=theme-color]').content = isDark ? '#211b22' : '#faf7f5'
  }
  theme()
  dark.addEventListener('change', theme)
  mode.addEventListener('click', () => {
    preference = root.dataset.theme === 'dark' ? 'light' : 'dark'
    try {
      localStorage.setItem('professor-showcase-theme', preference)
    } catch {
      /* still works in this tab */
    }
    theme()
  })
  const menu = $('.menu-toggle')
  const nav = $('#site-nav')
  function toggleNav(open) {
    nav.classList.toggle('open', open)
    menu.setAttribute('aria-expanded', String(open))
    menu.setAttribute('aria-label', open ? '收起导航' : '展开导航')
    menu.querySelector('use').setAttribute('href', open ? '#i-close' : '#i-menu')
  }
  menu.addEventListener('click', (e) => {
    const open = menu.getAttribute('aria-expanded') !== 'true'
    toggleNav(open)
    if (open && e.detail === 0) nav.querySelector('a').focus()
  })
  nav.addEventListener('click', () => toggleNav(false))
  document.addEventListener('pointerdown', (e) => {
    if (nav.classList.contains('open') && !e.target.closest('.site-header')) toggleNav(false)
  })
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && nav.classList.contains('open')) {
      toggleNav(false)
      menu.focus()
    }
  })
  matchMedia('(max-width:760px)').addEventListener('change', () => toggleNav(false))

  function tabs(selector, choose) {
    const group = $$(selector)
    function pick(button) {
      group.forEach((b) => {
        b.setAttribute('aria-selected', String(b === button))
        b.tabIndex = b === button ? 0 : -1
      })
      choose(button)
    }
    group.forEach((b, i) => {
      b.addEventListener('click', () => pick(b))
      b.addEventListener('keydown', (e) => {
        const delta = ['ArrowRight', 'ArrowDown'].includes(e.key)
          ? 1
          : ['ArrowLeft', 'ArrowUp'].includes(e.key)
            ? -1
            : 0
        if (!delta && e.key !== 'Home' && e.key !== 'End') return
        e.preventDefault()
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? group.length - 1
              : (i + delta + group.length) % group.length
        pick(group[next])
        group[next].focus()
      })
    })
  }
  const paper = $('.paper'),
    body = $('.paper-body'),
    answer = $('#demo-answer'),
    note = $('.chat-note')
  const fileHtml = body.innerHTML
  const scenes = {
    file: {
      type: 'CSV',
      name: '周末书店活动.csv',
      body: fileHtml,
      answer: '两场活动共 30 人报名。周六读书会 18 人，周日插画课 12 人。',
    },
    instruction: {
      type: '指令',
      name: '活动简报模板',
      body: '<p class="rule-preview"><strong>本轮要求</strong><br>先写报名总数，再按日期列出活动。</p>',
      answer: '报名总数：30 人。\n周六 · 读书会 18 人；周日 · 插画课 12 人。',
    },
    branch: {
      type: '分支',
      name: '同一问题的两次回答',
      body: '<div class="branch-preview">选择一个回答版本<div class="branch-choices" aria-label="示例回答分支"><button type="button" data-choice="a" aria-pressed="true">回答 A</button><button type="button" data-choice="b" aria-pressed="false">回答 B</button></div></div>',
      answer: '两场活动都安排在周末，周六报名人数比周日多 6 人。',
    },
  }
  let fullAnswer = scenes.file.answer,
    tick
  function renderAnswer(text, animate = true) {
    clearTimeout(tick)
    fullAnswer = text
    note.classList.remove('is-writing')
    if (!animate || reduce.matches || document.hidden) {
      answer.textContent = text
      return
    }
    let i = 0
    answer.textContent = ''
    note.classList.add('is-writing')
    const step = () => {
      i = Math.min(i + 2, text.length)
      answer.textContent = text.slice(0, i)
      if (i < text.length && !reduce.matches && !document.hidden) tick = setTimeout(step, 29)
      else {
        answer.textContent = text
        note.classList.remove('is-writing')
      }
    }
    step()
  }
  tabs('.demo-tabs [role=tab]', (button) => {
    const name = button.dataset.demo,
      next = scenes[name]
    $('.stage').dataset.mode = name
    paper.setAttribute('aria-labelledby', button.id)
    $('.paper-type').textContent = next.type
    $('.paper-name').textContent = next.name
    body.innerHTML = next.body
    paper.classList.remove('paper-turn')
    void paper.offsetWidth
    paper.classList.add('paper-turn')
    renderAnswer(next.answer)
  })
  body.addEventListener('click', (e) => {
    const target = e.target.closest('[data-choice]')
    if (!target) return
    body
      .querySelectorAll('[data-choice]')
      .forEach((b) => b.setAttribute('aria-pressed', String(b === target)))
    renderAnswer(
      target.dataset.choice === 'a'
        ? scenes.branch.answer
        : '读书会占总报名人数的 60%，插画课占 40%。建议优先确认周六的座位。'
    )
  })
  $('.replay').addEventListener('click', () => renderAnswer(fullAnswer))
  const stage = $('.stage')
  const pointer = matchMedia('(hover:hover) and (pointer:fine)')
  stage.addEventListener('pointermove', (e) => {
    if (reduce.matches || !pointer.matches) return
    const r = stage.getBoundingClientRect()
    stage.style.setProperty('--dx', ((e.clientX - r.left) / r.width - 0.5) * 6 + 'px')
    stage.style.setProperty('--dy', ((e.clientY - r.top) / r.height - 0.5) * 5 + 'px')
  })
  const clearParallax = () => {
    stage.style.removeProperty('--dx')
    stage.style.removeProperty('--dy')
  }
  stage.addEventListener('pointerleave', clearParallax)
  reduce.addEventListener('change', () => {
    if (reduce.matches) {
      clearParallax()
      renderAnswer(fullAnswer, false)
    }
  })

  const screens = {
    chat: ['desktop-chat.webp', 'Windows · 文件对话', 'Windows 应用中基于文件展开的结构化对话'],
    home: ['desktop-home.webp', 'Windows · 欢迎工作台', 'Windows 欢迎工作台、项目与消息输入区'],
    mobile: ['mobile-home.webp', 'Android · 首页', 'Android 应用实际首页与底部输入工具'],
  }
  const display = $('#screen-image'),
    preview = $('#screen-panel'),
    dialog = $('.lightbox'),
    zoom = $('.zoom')
  let screen = 'chat',
    switching = 0
  tabs('.screen-tabs [role=tab]', async (button) => {
    const key = button.dataset.screen,
      entry = screens[key],
      ticket = ++switching
    const next = new Image()
    next.src = './media/' + entry[0]
    try {
      await next.decode()
    } catch {
      if (ticket === switching) $('#screen-caption').textContent = '截图暂时无法加载，请重新选择。'
      return
    }
    if (ticket !== switching) return
    screen = key
    display.src = next.src
    display.alt = entry[2]
    display.classList.toggle('mobile-shot', key === 'mobile')
    display.classList.remove('switching')
    void display.offsetWidth
    display.classList.add('switching')
    $('#screen-caption').textContent = entry[1]
    preview.setAttribute('aria-labelledby', button.id)
  })
  if (matchMedia('(max-width:760px)').matches) $('#screen-mobile').click()
  zoom.addEventListener('click', () => {
    if (!display.complete || !display.naturalWidth) return
    $('#zoom-image').src = display.currentSrc
    $('#zoom-image').alt = display.alt
    $('#zoom-caption').textContent = screens[screen][1]
    dialog.showModal()
    document.body.classList.add('modal-open')
  })
  $('.close-lightbox').addEventListener('click', () => dialog.close())
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return
    const r = dialog.getBoundingClientRect()
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
      dialog.close()
  })
  dialog.addEventListener('close', () => {
    document.body.classList.remove('modal-open')
    zoom.focus({ preventScroll: true })
  })
  if ('IntersectionObserver' in window) {
    root.classList.add('motion-on')
    const revealer = new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add('is-visible')
            revealer.unobserve(e.target)
          }
        }),
      { threshold: 0.08 }
    )
    $$('.reveal').forEach((el) => revealer.observe(el))
    const sceneObserver = new IntersectionObserver(([entry]) =>
      stage.classList.toggle('on-stage', entry.isIntersecting)
    )
    sceneObserver.observe(stage)
    const current = new IntersectionObserver(
      (entries) =>
        entries.forEach((e) => {
          if (!e.isIntersecting) return
          $$('#site-nav a').forEach((a) => {
            if (a.hash === '#' + e.target.id) a.setAttribute('aria-current', 'location')
            else a.removeAttribute('aria-current')
          })
        }),
      { rootMargin: '-12% 0px -55% 0px' }
    )
    $$('main > section[id]').forEach((el) => current.observe(el))
  }
  let scrolling = false
  function progress() {
    scrolling = false
    const height = root.scrollHeight - innerHeight
    root.style.setProperty(
      '--progress',
      String(height > 0 ? Math.min(1, Math.max(0, scrollY / height)) : 0)
    )
  }
  addEventListener(
    'scroll',
    () => {
      if (!scrolling) {
        scrolling = true
        requestAnimationFrame(progress)
      }
    },
    { passive: true }
  )
  progress()
  let last = 0,
    pending = false
  async function showRelease() {
    if (pending || document.hidden || Date.now() - last < 60000) return
    pending = true
    last = Date.now()
    try {
      const release = await window.ProfessorReleases.latest()
      $$('[data-version]').forEach((e) => {
        e.textContent = release.tag
      })
      $$('[data-size]').forEach((e) => {
        const a = release.assets[e.dataset.size]
        e.textContent = a ? '· ' + (a.bytes / 1048576).toFixed(1) + ' MiB' : ''
      })
    } catch {
      $('.release-tag [data-version]').textContent = '最新正式版'
      $('.release-text [data-version]').textContent = ''
      $$('[data-size]').forEach((e) => {
        e.textContent = ''
      })
    } finally {
      pending = false
    }
  }
  void showRelease()
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) renderAnswer(fullAnswer, false)
    else void showRelease()
  })
  addEventListener('online', () => {
    last = 0
    void showRelease()
  })
  setInterval(showRelease, 300000)
})()
