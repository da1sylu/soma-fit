const hideAfter = 3000
const managed = new Map()
let app = null
let appObserver = null

function scheduleHide(element, timer, hovered) {
  clearTimeout(timer.value)
  timer.value = window.setTimeout(() => {
    if (!hovered.value && !element.hasAttribute('data-scrollbar-active')) {
      element.removeAttribute('data-scrollbar-visible')
    }
  }, hideAfter)
}

function attachScroller(element) {
  const timer = {value: 0}
  const hovered = {value: false}

  const reveal = () => {
    element.setAttribute('data-scrollbar-visible', '')
    scheduleHide(element, timer, hovered)
  }

  const nearScrollbar = event => {
    if (event.pointerType === 'touch') return false
    const rect = element.getBoundingClientRect()
    const style = getComputedStyle(element)
    const vertical = ['auto', 'scroll'].includes(style.overflowY) &&
      element.scrollHeight > element.clientHeight
    const horizontal = ['auto', 'scroll'].includes(style.overflowX) &&
      element.scrollWidth > element.clientWidth
    return vertical &&
      event.clientX >= rect.right - 12 && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom ||
      horizontal &&
      event.clientY >= rect.bottom - 12 && event.clientY <= rect.bottom &&
      event.clientX >= rect.left && event.clientX <= rect.right
  }

  const onScroll = () => reveal()
  const onPointerMove = event => {
    const isHovered = nearScrollbar(event)
    if (isHovered) {
      hovered.value = true
      element.setAttribute('data-scrollbar-hover', '')
      reveal()
    } else if (hovered.value) {
      hovered.value = false
      element.removeAttribute('data-scrollbar-hover')
      scheduleHide(element, timer, hovered)
    }
  }
  const onPointerLeave = () => {
    if (!hovered.value) return
    hovered.value = false
    element.removeAttribute('data-scrollbar-hover')
    scheduleHide(element, timer, hovered)
  }
  const onPointerDown = event => {
    if (!nearScrollbar(event)) return
    element.setAttribute('data-scrollbar-active', '')
    reveal()
  }
  const onPointerEnd = () => {
    if (!element.hasAttribute('data-scrollbar-active')) return
    element.removeAttribute('data-scrollbar-active')
    scheduleHide(element, timer, hovered)
  }

  element.addEventListener('scroll', onScroll, {passive: true})
  element.addEventListener('pointermove', onPointerMove, {passive: true})
  element.addEventListener('pointerleave', onPointerLeave)
  element.addEventListener('pointerdown', onPointerDown, {passive: true})
  window.addEventListener('pointerup', onPointerEnd, {passive: true})
  window.addEventListener('pointercancel', onPointerEnd, {passive: true})

  return () => {
    clearTimeout(timer.value)
    element.removeEventListener('scroll', onScroll)
    element.removeEventListener('pointermove', onPointerMove)
    element.removeEventListener('pointerleave', onPointerLeave)
    element.removeEventListener('pointerdown', onPointerDown)
    window.removeEventListener('pointerup', onPointerEnd)
    window.removeEventListener('pointercancel', onPointerEnd)
    element.removeAttribute('data-scrollbar-visible')
    element.removeAttribute('data-scrollbar-hover')
    element.removeAttribute('data-scrollbar-active')
  }
}

function canScroll(element) {
  if (element === app) return true
  const style = getComputedStyle(element)
  return ['auto', 'scroll'].includes(style.overflowX) ||
    ['auto', 'scroll'].includes(style.overflowY)
}

function updateScrollbarBounds() {
  if (!app) return
  const appRect = app.getBoundingClientRect()
  const nav = app.querySelector('.bottom-nav')
  const navRect = nav?.getBoundingClientRect()
  let boundary = navRect?.top ?? appRect.bottom

  if (navRect) {
    const alignmentTolerance = navRect.height * 0.4
    const bottomOverlays = [...app.querySelectorAll('*')].filter(element => {
      if (nav.contains(element)) return false
      const style = getComputedStyle(element)
      if (!['fixed', 'sticky'].includes(style.position) ||
          style.display === 'none' ||
          style.visibility === 'hidden' ||
          Number(style.opacity) === 0) return false

      const rect = element.getBoundingClientRect()
      const horizontalOverlap = Math.max(
        0,
        Math.min(rect.right, appRect.right) - Math.max(rect.left, appRect.left),
      )
      return rect.height > 0 &&
        horizontalOverlap >= appRect.width * 0.75 &&
        rect.bottom <= navRect.top &&
        navRect.top - rect.bottom <= alignmentTolerance
    })

    for (const overlay of bottomOverlays) {
      boundary = Math.min(boundary, overlay.getBoundingClientRect().top)
    }
  }

  const inset = `${Math.max(0, appRect.bottom - boundary)}px`
  if (app.style.getPropertyValue('--scrollbar-bottom-inset') !== inset) {
    app.style.setProperty('--scrollbar-bottom-inset', inset)
  }
}

function resetPageScroll() {
  if (!app) return
  app.scrollTop = 0
  app.scrollLeft = 0
  for (const element of managed.keys()) {
    element.scrollTop = 0
    element.scrollLeft = 0
  }
  window.scrollTo(0, 0)
}

function mountApp() {
  const next = document.querySelector('main.app')
  if (next === app) return

  appObserver?.disconnect()
  for (const dispose of managed.values()) dispose()
  managed.clear()
  app = next
  if (!app) return

  const scan = () => {
    const candidates = [app, ...app.querySelectorAll('*')].filter(canScroll)
    const current = new Set(candidates)
    for (const element of candidates) {
      if (!managed.has(element)) managed.set(element, attachScroller(element))
    }
    for (const [element, dispose] of managed) {
      if (!current.has(element) || !element.isConnected) {
        dispose()
        managed.delete(element)
      }
    }
    updateScrollbarBounds()
  }
  const onNavigation = event => {
    const target = event.target instanceof Element
      ? event.target.closest('.bottom-nav .nav-item')
      : null
    if (!target || !app.contains(target)) return
    resetPageScroll()
    requestAnimationFrame(resetPageScroll)
  }

  app.addEventListener('click', onNavigation)
  app.scrollTop = 0
  app.scrollLeft = 0
  window.scrollTo(0, 0)
  scan()
  appObserver = new MutationObserver(scan)
  appObserver.observe(app, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'style'],
  })
}

const rootObserver = new MutationObserver(mountApp)
rootObserver.observe(document.documentElement, {childList: true, subtree: true})
window.addEventListener('popstate', resetPageScroll)
window.addEventListener('hashchange', resetPageScroll)
window.addEventListener('resize', updateScrollbarBounds, {passive: true})
mountApp()
