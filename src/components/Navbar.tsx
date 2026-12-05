import { useState, useEffect } from 'react'
import { href, homeHref, bookHref } from '../utils/nav'
import AccountLink from './AccountLink'

const BASE = (import.meta as any).env?.BASE_URL ?? '/'

const NAV_LINKS = [
  { label: 'Services',     href: homeHref('services') },
  { label: 'How It Works', href: homeHref('how-it-works') },
  { label: 'Coaches',      href: homeHref('coaches') },
  { label: 'Tools',        href: homeHref('tools') },
  { label: 'Blog',         href: href('/blog') },
  { label: 'Free Stuff',   href: href('/guides') },
  { label: 'Shop',         href: href('/shop') },
]

export default function Navbar() {
  const [scrolled, setScrolled] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 40)
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => window.removeEventListener('scroll', onScroll)
  }, [])

  return (
    <nav
      className="fixed top-0 left-0 right-0 z-50 transition-all duration-300"
      style={scrolled ? {
        background: 'var(--nav-overlay)',
        backdropFilter: 'blur(8px)',
        borderBottom: '1px solid var(--border)',
      } : {}}
    >
      <div className="max-w-7xl mx-auto px-6 py-4 flex items-center justify-between">
        {/* Logo */}
        <a href={href('/')} className="inline-flex items-center">
          <img
            src={`${BASE}logo.svg`}
            alt="Axis Training Systems"
            style={{ height: 32, width: 'auto', filter: 'var(--logo-filter)' }}
          />
        </a>

        {/* Desktop links */}
        <div className="hidden md:flex items-center gap-8">
          {NAV_LINKS.map(link => (
            <a
              key={link.label}
              href={link.href}
              style={{ color: 'var(--text-2)', fontSize: '.7rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase', transition: 'color .2s' }}
              onMouseEnter={e => (e.currentTarget.style.color = 'var(--text)')}
              onMouseLeave={e => (e.currentTarget.style.color = 'var(--text-2)')}
            >
              {link.label}
            </a>
          ))}
        </div>

        {/* Desktop CTA */}
        <div className="hidden md:flex items-center gap-5">
          <AccountLink
            className="text-xs font-bold tracking-widest uppercase transition-colors"
            style={{ color: 'var(--text-3)' }}
          />
          <a
            href={bookHref()}
            className="text-xs font-black px-5 py-2.5 rounded tracking-widest uppercase transition-colors"
            style={{ border: '1px solid var(--border)', color: 'var(--text)' }}
            onMouseEnter={e => (e.currentTarget.style.borderColor = '#272C84')}
            onMouseLeave={e => (e.currentTarget.style.borderColor = 'var(--border)')}
          >
            Book a Call
          </a>
          <a
            href={homeHref('coaches')}
            className="text-white text-xs font-black px-5 py-2.5 rounded tracking-widest uppercase transition-colors"
            style={{ background: '#272C84' }}
            onMouseEnter={e => (e.currentTarget.style.background = '#1a1f6b')}
            onMouseLeave={e => (e.currentTarget.style.background = '#272C84')}
          >
            Work With Us
          </a>
        </div>

        {/* Mobile toggle */}
        <button
          className="md:hidden p-1"
          style={{ color: 'var(--text)' }}
          onClick={() => setMenuOpen(v => !v)}
          aria-label="Toggle menu"
        >
          {menuOpen ? (
            <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          ) : (
            <svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><line x1="3" y1="6" x2="21" y2="6"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="18" x2="21" y2="18"/></svg>
          )}
        </button>
      </div>

      {/* Mobile menu */}
      {menuOpen && (
        <div className="md:hidden px-6 pb-6 pt-2 flex flex-col gap-5" style={{ background: 'var(--bg)', borderTop: '1px solid var(--border)' }}>
          {NAV_LINKS.map(link => (
            <a
              key={link.label}
              href={link.href}
              onClick={() => setMenuOpen(false)}
              style={{ color: 'var(--text)', fontSize: '.875rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase' }}
            >
              {link.label}
            </a>
          ))}
          <a
            href={homeHref('coaches')}
            onClick={() => setMenuOpen(false)}
            style={{ color: 'var(--text)', fontSize: '.875rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase' }}
          >
            Book a Call
          </a>
          <AccountLink
            style={{ color: 'var(--text-3)', fontSize: '.875rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase' }}
          />
          <a
            href={homeHref('coaches')}
            onClick={() => setMenuOpen(false)}
            className="text-white text-xs font-black px-5 py-3 rounded text-center tracking-widest uppercase"
            style={{ background: '#272C84' }}
          >
            Work With Us
          </a>
        </div>
      )}
    </nav>
  )
}
