import { useState, useEffect, useMemo } from 'react'
import { getCoachBySlug } from '../data/coaches'
import { href, applyHref, adminHref, bookCoachHref } from '../utils/nav'
import { supabaseConfigured } from '../lib/supabase'
import { fetchCoachPageTestimonials } from '../lib/testimonialsApi'
import { fetchVisibleCoachProfiles } from '../lib/coachProfiles'
import type { CoachProfileRow } from '../lib/coachProfiles'
import { SEED_TESTIMONIALS } from '../data/testimonials'
import type { Testimonial } from '../data/testimonials'
import ShopStrip from '../components/ShopStrip'

const BASE = (import.meta as any).env?.BASE_URL ?? '/'

interface Props { slug: string }

/** What this page draws, once the database row and the static entry are merged. */
interface CoachView {
  slug: string
  name: string
  firstName: string
  role: string
  tagline: string
  bio: string[]
  coachingPhilosophy: string
  specialties: string[]
  services: { name: string; price: string; description: string }[]
  stats: { label: string; value: string }[]
  photo?: string | null
  ctaBg?: string | null
}

export default function CoachPage({ slug }: Props) {
  const staticCoach = getCoachBySlug(slug)

  /**
   * The admin panel owns this copy now, and the static entry is the fallback.
   *
   * The merge is FIELD BY FIELD on purpose. A profile row that leaves the
   * tagline empty keeps the written one rather than opening a gap, so an admin
   * editing one line never blanks the rest of the page.
   *
   * Hidden means hidden. 032 seeds every static coach into coach_profiles, so
   * when the visible fetch ANSWERS and this slug is not in the answer, the
   * studio hid this coach on purpose and the page returns the not-found path
   * rather than quietly rendering the static copy. Only an outage (null) keeps
   * the static fallback: an unreachable table is not "no such coach".
   */
  const [row, setRow] = useState<CoachProfileRow | null>(null)
  const [profileChecked, setProfileChecked] = useState(false)
  const [hiddenByAnswer, setHiddenByAnswer] = useState(false)

  useEffect(() => {
    let cancelled = false
    fetchVisibleCoachProfiles()
      .then(rows => {
        if (cancelled) return
        if (rows) {
          const found = rows.find(r => r.slug === slug) ?? null
          setRow(found)
          setHiddenByAnswer(!found)
        }
        setProfileChecked(true)
      })
      .catch(() => { if (!cancelled) setProfileChecked(true) })
    return () => { cancelled = true }
  }, [slug])

  const coach = useMemo<CoachView | null>(() => {
    if (hiddenByAnswer) return null
    if (!staticCoach && !row) return null
    const name = row?.name || staticCoach?.name || ''
    const dbBio = row?.bio ?? []
    const dbSpecialties = row?.specialties ?? []
    const dbServices = row?.services ?? []
    const dbStats = row?.stats ?? []
    return {
      slug,
      name,
      firstName: row?.first_name || staticCoach?.firstName || name.split(' ')[0] || '',
      role: row?.role_title || staticCoach?.role || '',
      tagline: row?.tagline || staticCoach?.tagline || '',
      bio: dbBio.length ? dbBio : staticCoach?.bio ?? [],
      coachingPhilosophy: row?.philosophy || staticCoach?.coachingPhilosophy || '',
      specialties: dbSpecialties.length ? dbSpecialties : staticCoach?.specialties ?? [],
      services: dbServices.length ? dbServices : staticCoach?.services ?? [],
      stats: dbStats.length ? dbStats : staticCoach?.stats ?? [],
      photo: row?.photo_url || staticCoach?.photo,
      ctaBg: row?.cta_bg_url || staticCoach?.ctaBg,
    }
  }, [slug, row, staticCoach, hiddenByAnswer])

  const hasCoach = coach !== null

  // Coaches manage these from their portal now. Seeded from the static data so the
  // first paint is never empty while the fetch is in flight. Testimonials never
  // come from the profile row: they have their own table and their own approval.
  const [testimonials, setTestimonials] = useState<Testimonial[]>(() =>
    SEED_TESTIMONIALS
      .filter(t => t.coachSlug === slug && t.showOnCoach)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  )

  useEffect(() => {
    if (!hasCoach) return
    let cancelled = false
    fetchCoachPageTestimonials(slug, !supabaseConfigured)
      .then(rows => { if (!cancelled) setTestimonials(rows) })
      .catch(() => { /* keep the static seed */ })
    return () => { cancelled = true }
  }, [slug, hasCoach])

  if (!coach) {
    // A profile created in the admin panel has no static entry, so "not found"
    // is only true once the lookup has actually come back. Answering 404 first
    // and content second would flash the wrong page at a real coach.
    if (!profileChecked) {
      return (
        <div style={{ background: 'var(--bg)', minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <p style={{ color: 'var(--text-4)', fontWeight: 900, fontSize: '.7rem', letterSpacing: '.3em', textTransform: 'uppercase' }}>Loading</p>
        </div>
      )
    }
    return (
      <div style={{ background: 'var(--bg)', minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', flexDirection: 'column', gap: '1.5rem' }}>
        <p style={{ color: 'var(--text)', fontWeight: 900, fontSize: '.7rem', letterSpacing: '.3em', textTransform: 'uppercase' }}>404</p>
        <h1 style={{ color: 'var(--text)', fontWeight: 900, fontSize: '2rem', textTransform: 'uppercase' }}>Coach Not Found</h1>
        <a href={href('/')} style={{ color: 'var(--text-2)', fontSize: '.8rem', textDecoration: 'underline' }}>← Back to site</a>
      </div>
    )
  }

  return (
    <div style={{ background: 'var(--bg)', minHeight: '100vh' }}>
      {/* ── Mini Nav ─────────────────────────────────────────────────────── */}
      <nav style={{ position: 'sticky', top: 0, zIndex: 50, background: 'var(--nav-overlay)', backdropFilter: 'blur(8px)', borderBottom: '1px solid var(--border)', padding: '0 2rem', display: 'flex', alignItems: 'center', height: '3.5rem', gap: '1.5rem' }}>
        <a href={href('/')}>
          <img src={`${BASE}logo.svg`} alt="Axis" style={{ height: 24, filter: 'var(--logo-filter)' }} />
        </a>
        <span style={{ color: 'var(--text-3)', fontSize: '.65rem', fontWeight: 700, letterSpacing: '.2em', textTransform: 'uppercase' }}>Coaches</span>
        <span style={{ color: 'var(--text-3)' }}>›</span>
        <span style={{ color: 'var(--text-2)', fontSize: '.7rem', fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase' }}>{coach.name}</span>

        <div style={{ marginLeft: 'auto', display: 'flex', gap: '1rem', alignItems: 'center' }}>
          <a
            href={href('/')}
            style={{ color: 'var(--text-2)', fontSize: '.65rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase', textDecoration: 'none', transition: 'color .15s' }}
            onMouseEnter={e => e.currentTarget.style.color = 'var(--text-3)'}
            onMouseLeave={e => e.currentTarget.style.color = 'var(--text-2)'}
          >
            All Coaches
          </a>
          <a
            href={href('/shop')}
            style={{ color: 'var(--text-2)', fontSize: '.65rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase', textDecoration: 'none', transition: 'color .15s' }}
            onMouseEnter={e => e.currentTarget.style.color = 'var(--text-3)'}
            onMouseLeave={e => e.currentTarget.style.color = 'var(--text-2)'}
          >
            Shop
          </a>
          <a
            href={applyHref(coach.slug)}
            style={{ background: '#272C84', color: '#ffffff', fontSize: '.65rem', fontWeight: 900, letterSpacing: '.15em', textTransform: 'uppercase', padding: '.4rem 1rem', borderRadius: '.2rem', textDecoration: 'none', transition: 'background .15s' }}
            onMouseEnter={e => e.currentTarget.style.background = '#1a1f6b'}
            onMouseLeave={e => e.currentTarget.style.background = '#272C84'}
          >
            Apply
          </a>
        </div>
      </nav>

      {/* ── Hero ─────────────────────────────────────────────────────────── */}
      <section style={{ padding: '6rem 2rem 4rem', borderBottom: '1px solid var(--surface)' }}>
        <div style={{ maxWidth: 960, margin: '0 auto' }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '3rem', alignItems: 'flex-start' }}>
            {/* Avatar */}
            <div style={{ flexShrink: 0 }}>
              {coach.photo ? (
                <img
                  src={coach.photo} alt={coach.name}
                  style={{ width: 140, height: 140, borderRadius: '50%', objectFit: 'cover', border: '3px solid var(--border)' }}
                />
              ) : (
                <div style={{ width: 120, height: 120, borderRadius: '50%', background: 'var(--surface)', border: '2px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <span style={{ color: 'var(--text)', fontWeight: 900, fontSize: '3rem' }}>{coach.firstName.charAt(0)}</span>
                </div>
              )}
            </div>
            {/* Name + role */}
            <div style={{ flex: 1, minWidth: 260 }}>
              <p style={{ color: 'var(--text)', fontSize: '.65rem', fontWeight: 900, letterSpacing: '.35em', textTransform: 'uppercase', marginBottom: '.5rem' }}>{coach.role}</p>
              <h1 style={{ color: 'var(--text)', fontWeight: 900, fontSize: 'clamp(2.5rem, 7vw, 5rem)', textTransform: 'uppercase', letterSpacing: '-.02em', lineHeight: 0.9, marginBottom: '1.25rem' }}>
                {coach.name}
              </h1>
              <p style={{ color: 'var(--text-2)', fontSize: '1rem', lineHeight: 1.6, maxWidth: 520, marginBottom: '2rem' }}>{coach.tagline}</p>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem' }}>
                <a
                  href={applyHref(coach.slug)}
                  style={{ background: '#272C84', color: '#ffffff', fontWeight: 900, fontSize: '.75rem', letterSpacing: '.2em', textTransform: 'uppercase', padding: '.875rem 2rem', borderRadius: '.25rem', textDecoration: 'none', transition: 'background .15s' }}
                  onMouseEnter={e => e.currentTarget.style.background = '#1a1f6b'}
                  onMouseLeave={e => e.currentTarget.style.background = '#272C84'}
                >
                  Apply to Work With {coach.firstName}
                </a>
                <a
                  href={bookCoachHref(slug)}
                  style={{ background: 'transparent', border: '1px solid #3a3f47', color: 'var(--text)', fontWeight: 900, fontSize: '.75rem', letterSpacing: '.2em', textTransform: 'uppercase', padding: '.875rem 2rem', borderRadius: '.25rem', textDecoration: 'none', transition: 'border-color .15s' }}
                  onMouseEnter={e => e.currentTarget.style.borderColor = '#272C84'}
                  onMouseLeave={e => e.currentTarget.style.borderColor = 'var(--steel)'}
                >
                  Book a Consultation
                </a>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ── Stats bar ────────────────────────────────────────────────────── */}
      {coach.stats.length > 0 && (
      <section style={{ borderBottom: '1px solid var(--surface)', background: 'var(--bg)' }}>
        <div style={{ maxWidth: 960, margin: '0 auto', padding: '0 2rem', display: 'flex', flexWrap: 'wrap' }}>
          {coach.stats.map((s, i) => (
            <div key={i} style={{ flex: '1 1 120px', padding: '2rem 1.5rem', borderRight: i < coach.stats.length - 1 ? '1px solid var(--surface)' : 'none' }}>
              <p style={{ color: 'var(--text)', fontWeight: 900, fontSize: '1.6rem', letterSpacing: '-.02em', marginBottom: '.25rem' }}>{s.value}</p>
              <p style={{ color: 'var(--text-3)', fontSize: '.65rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase' }}>{s.label}</p>
            </div>
          ))}
        </div>
      </section>
      )}

      {/* ── Bio ──────────────────────────────────────────────────────────── */}
      <section style={{ padding: '5rem 2rem', borderBottom: '1px solid var(--surface)' }}>
        <div style={{ maxWidth: 960, margin: '0 auto', display: 'grid', gap: '3rem', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
          <div>
            <p style={{ color: 'var(--text)', fontSize: '.65rem', fontWeight: 900, letterSpacing: '.35em', textTransform: 'uppercase', marginBottom: '1.5rem' }}>About</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
              {coach.bio.map((p, i) => (
                <p key={i} style={{ color: 'var(--text-3)', fontSize: '.95rem', lineHeight: 1.8 }}>{p}</p>
              ))}
            </div>
          </div>
          <div>
            {/* Philosophy pull-quote */}
            <p style={{ color: 'var(--text)', fontSize: '.65rem', fontWeight: 900, letterSpacing: '.35em', textTransform: 'uppercase', marginBottom: '1.5rem' }}>Coaching Philosophy</p>
            <blockquote style={{ borderLeft: '3px solid #272C84', paddingLeft: '1.5rem', marginBottom: '2.5rem' }}>
              <p style={{ color: 'var(--text)', fontSize: '1.1rem', fontWeight: 700, lineHeight: 1.6, fontStyle: 'italic' }}>"{coach.coachingPhilosophy}"</p>
            </blockquote>
            {/* Specialties */}
            <p style={{ color: 'var(--text)', fontSize: '.65rem', fontWeight: 900, letterSpacing: '.35em', textTransform: 'uppercase', marginBottom: '1rem' }}>Specialties</p>
            <ul style={{ listStyle: 'none', padding: 0, display: 'flex', flexDirection: 'column', gap: '.6rem' }}>
              {coach.specialties.map((s, i) => (
                <li key={i} style={{ display: 'flex', alignItems: 'center', gap: '.75rem', color: 'var(--text-2)', fontSize: '.875rem' }}>
                  <span style={{ width: 4, height: 4, background: '#272C84', borderRadius: '50%', flexShrink: 0 }} />
                  {s}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* ── Services ─────────────────────────────────────────────────────── */}
      {coach.services.length > 0 && (
      <section style={{ padding: '5rem 2rem', background: 'var(--bg)', borderBottom: '1px solid var(--surface)' }}>
        <div style={{ maxWidth: 960, margin: '0 auto' }}>
          <p style={{ color: 'var(--text)', fontSize: '.65rem', fontWeight: 900, letterSpacing: '.35em', textTransform: 'uppercase', marginBottom: '.75rem' }}>Services</p>
          <h2 style={{ color: 'var(--text)', fontWeight: 900, fontSize: 'clamp(1.75rem, 4vw, 3rem)', textTransform: 'uppercase', letterSpacing: '-.02em', marginBottom: '3rem' }}>
            Work With {coach.firstName}
          </h2>
          <div style={{ display: 'grid', gap: '1.5rem', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))' }}>
            {coach.services.map((s, i) => (
              <div key={i} style={{ background: 'var(--bg)', border: '1px solid var(--border)', padding: '2rem', borderRadius: '.25rem', display: 'flex', flexDirection: 'column', gap: '.75rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '1rem', flexWrap: 'wrap' }}>
                  <p style={{ color: 'var(--text)', fontWeight: 900, fontSize: '.9rem', textTransform: 'uppercase', letterSpacing: '.05em' }}>{s.name}</p>
                  <span style={{ color: 'var(--text)', fontWeight: 900, fontSize: '.875rem', whiteSpace: 'nowrap' }}>{s.price}</span>
                </div>
                <p style={{ color: 'var(--text-2)', fontSize: '.85rem', lineHeight: 1.7 }}>{s.description}</p>
                <a
                  href={applyHref(coach.slug)}
                  style={{ marginTop: 'auto', display: 'inline-block', background: 'transparent', border: '1px solid var(--border)', color: 'var(--text-3)', fontSize: '.65rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase', padding: '.6rem 1.25rem', borderRadius: '.2rem', textDecoration: 'none', transition: 'border-color .15s, color .15s', alignSelf: 'flex-start' }}
                  onMouseEnter={e => { e.currentTarget.style.borderColor = '#272C84'; e.currentTarget.style.color = 'var(--text)' }}
                  onMouseLeave={e => { e.currentTarget.style.borderColor = 'var(--border)'; e.currentTarget.style.color = 'var(--text-3)' }}
                >
                  Apply for this service →
                </a>
              </div>
            ))}
          </div>
        </div>
      </section>
      )}

      {/* ── Testimonials ─────────────────────────────────────────────────── */}
      {testimonials.length > 0 && (
      <section style={{ padding: '5rem 2rem', borderBottom: '1px solid var(--surface)' }}>
        <div style={{ maxWidth: 960, margin: '0 auto' }}>
          <p style={{ color: 'var(--text)', fontSize: '.65rem', fontWeight: 900, letterSpacing: '.35em', textTransform: 'uppercase', marginBottom: '.75rem' }}>Results</p>
          <h2 style={{ color: 'var(--text)', fontWeight: 900, fontSize: 'clamp(1.75rem, 4vw, 3rem)', textTransform: 'uppercase', letterSpacing: '-.02em', marginBottom: '3rem' }}>
            Athlete Outcomes
          </h2>
          <div style={{ display: 'grid', gap: '1.5rem', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))' }}>
            {testimonials.map(t => (
              <div key={t.id} style={{ background: 'var(--bg)', border: '1px solid var(--border)', padding: '2rem', borderRadius: '.25rem', display: 'flex', flexDirection: 'column', gap: '1rem' }}>
                {/* Quote mark */}
                <span style={{ color: 'var(--text)', fontSize: '2rem', fontWeight: 900, lineHeight: 1, opacity: .6 }}>"</span>
                <p style={{ color: 'var(--text-dim)', fontSize: '.875rem', lineHeight: 1.8, flex: 1 }}>{t.quote}</p>
                <div style={{ borderTop: '1px solid var(--surface)', paddingTop: '1rem', display: 'flex', alignItems: 'center', gap: '.875rem' }}>
                  {t.photo ? (
                    <img
                      src={t.photo}
                      alt={t.athlete}
                      style={{ width: 42, height: 42, borderRadius: '50%', objectFit: 'cover', flexShrink: 0, border: '2px solid var(--border)' }}
                    />
                  ) : (
                    <div style={{ width: 42, height: 42, borderRadius: '50%', background: 'var(--surface)', border: '2px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                      <span style={{ color: 'var(--text)', fontWeight: 900, fontSize: '1rem' }}>{t.athlete[0]}</span>
                    </div>
                  )}
                  <div>
                    <p style={{ color: 'var(--text)', fontWeight: 700, fontSize: '.8rem', marginBottom: '.2rem' }}>{t.athlete}</p>
                    <p style={{ color: 'var(--text)', fontSize: '.6rem', fontWeight: 700, letterSpacing: '.1em', textTransform: 'uppercase' }}>{t.result}</p>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>
      )}

      {/* ── CTA ──────────────────────────────────────────────────────────── */}
      <section style={{ position: 'relative', padding: '7rem 2rem', overflow: 'hidden' }}>
        {/* Background image */}
        {coach.ctaBg && (
          <img
            src={coach.ctaBg}
            alt=""
            aria-hidden="true"
            style={{
              position: 'absolute', inset: 0,
              width: '100%', height: '100%',
              objectFit: 'cover', objectPosition: 'center 30%',
              filter: 'grayscale(50%) brightness(0.35)',
              pointerEvents: 'none',
            }}
          />
        )}
        {/* Dark overlay — always dark regardless of theme (it's over a photo) */}
        <div style={{ position: 'absolute', inset: 0, background: 'linear-gradient(to bottom, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0.78) 60%, rgba(0,0,0,0.92) 100%)', pointerEvents: 'none' }} />
        <div style={{ position: 'relative', maxWidth: 700, margin: '0 auto', textAlign: 'center' }}>
          <p style={{ color: 'rgba(255,255,255,0.6)', fontSize: '.65rem', fontWeight: 900, letterSpacing: '.35em', textTransform: 'uppercase', marginBottom: '1rem' }}>Ready to Start?</p>
          <h2 style={{ color: '#ffffff', fontWeight: 900, fontSize: 'clamp(2rem, 5vw, 3.5rem)', textTransform: 'uppercase', letterSpacing: '-.02em', marginBottom: '1.5rem' }}>
            Apply to Work With {coach.name}
          </h2>
          <p style={{ color: 'rgba(255,255,255,0.65)', fontSize: '.95rem', lineHeight: 1.7, marginBottom: '2.5rem', maxWidth: 480, margin: '0 auto 2.5rem' }}>
            Fill out the application form. {coach.firstName} reviews every submission personally and will reach out within 24 hours.
          </p>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '.75rem', justifyContent: 'center' }}>
            <a
              href={applyHref(coach.slug)}
              style={{ display: 'inline-block', background: '#272C84', color: '#ffffff', fontWeight: 900, fontSize: '.8rem', letterSpacing: '.2em', textTransform: 'uppercase', padding: '1.125rem 2.5rem', borderRadius: '.25rem', textDecoration: 'none', transition: 'background .15s' }}
              onMouseEnter={e => e.currentTarget.style.background = '#1a1f6b'}
              onMouseLeave={e => e.currentTarget.style.background = '#272C84'}
            >
              Start Your Application →
            </a>
            <a
              href={bookCoachHref(slug)}
              style={{ display: 'inline-block', background: 'transparent', border: '1px solid rgba(255,255,255,.35)', color: '#ffffff', fontWeight: 900, fontSize: '.8rem', letterSpacing: '.2em', textTransform: 'uppercase', padding: '1.125rem 2.5rem', borderRadius: '.25rem', textDecoration: 'none', transition: 'border-color .15s' }}
              onMouseEnter={e => e.currentTarget.style.borderColor = '#272C84'}
              onMouseLeave={e => e.currentTarget.style.borderColor = 'rgba(255,255,255,.35)'}
            >
              Book a Consultation
            </a>
          </div>
        </div>
      </section>

      {/* ── Shop ─────────────────────────────────────────────────────────── */}
      <ShopStrip />

      {/* ── Footer strip ─────────────────────────────────────────────────── */}
      <div style={{ background: 'var(--bg)', borderTop: '1px solid var(--surface)', padding: '1.5rem 2rem', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '1rem' }}>
        <a href={href('/')}>
          <img src={`${BASE}logo.svg`} alt="Axis" style={{ height: 20, filter: 'var(--logo-filter)' }} />
        </a>
        <div style={{ display: 'flex', gap: '1.5rem', flexWrap: 'wrap' }}>
          <a href={href('/')} style={{ color: 'var(--text-3)', fontSize: '.65rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase', textDecoration: 'none' }}>← All Coaches</a>
          <a href={adminHref(coach.slug)} style={{ color: 'var(--text-3)', fontSize: '.65rem', fontWeight: 700, letterSpacing: '.15em', textTransform: 'uppercase', textDecoration: 'none' }}>Coach Admin</a>
        </div>
      </div>
    </div>
  )
}
