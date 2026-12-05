import { Keep } from '../../components/dashboard/KeepAlive'
import CalendarPanel from './CalendarPanel'
import BookingsPanel from './BookingsPanel'
import AvailabilityPanel from './settings/AvailabilityPanel'
import { HubTabs, HubEmpty, hubKeys, useHubView, type HubView } from '../../components/dashboard/HubTabs'

/**
 * Calendar: the week, the bookings on it, and the hours that decide what can
 * be booked. Three screens that were three places (a rail entry, another rail
 * entry, and a Settings sub-tab) and are one job.
 */
type View = 'calendar' | 'bookings' | 'availability'

const VIEWS: readonly HubView<View>[] = [
  { key: 'calendar',     label: 'Calendar',     keys: ['view_all_calendars', 'manage_bookings_all'] },
  { key: 'bookings',     label: 'Bookings',     keys: ['manage_bookings_all'] },
  // Setting a coach's hours is roster work, the key it carried as a Settings
  // sub-tab. It sits here because the calendar is where the hours are felt.
  { key: 'availability', label: 'Availability', keys: ['manage_staff'] },
]
const VIEW_KEYS: readonly View[] = VIEWS.map(v => v.key)

export const CALENDAR_KEYS = hubKeys(VIEWS)

export default function CalendarHub({ isDemo = false }: { isDemo?: boolean }) {
  const { view, setView, available, open, settled } = useHubView(VIEWS, VIEW_KEYS, 'calendar', isDemo)

  return (
    <div>
      <HubTabs label="Calendar sections" views={available} active={view} onSelect={setView} />
      <Keep active={open('calendar')}><CalendarPanel isDemo={isDemo} /></Keep>
      <Keep active={open('bookings')}><BookingsPanel isDemo={isDemo} /></Keep>
      <Keep active={open('availability')}><AvailabilityPanel isDemo={isDemo} /></Keep>
      {available.length === 0 && (
        <HubEmpty settled={settled}>You do not have access to the calendar, bookings or availability.</HubEmpty>
      )}
    </div>
  )
}
