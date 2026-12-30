import React, { useState, useEffect, useCallback, useRef } from 'react'
import ContributionGraph from './components/ContributionGraph.jsx'
import HabitTracker from './components/HabitTracker.jsx'
import TodoList from './components/TodoList.jsx'
import Login from './components/Login.jsx'
import Settings from './components/Settings.jsx'
import { apiFetch } from './api.js'
import { registerPush } from './push.js'

function getLogicalToday(dayStartHour = 0, dayStartMinute = 0) {
  const now = new Date()
  const nowMinutes = now.getHours() * 60 + now.getMinutes()
  const startMinutes = dayStartHour * 60 + dayStartMinute
  if (startMinutes > 0 && nowMinutes < startMinutes) {
    now.setDate(now.getDate() - 1)
  }
  const yyyy = now.getFullYear()
  const mm = String(now.getMonth() + 1).padStart(2, '0')
  const dd = String(now.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number)
  const date = new Date(y, m - 1, d)
  date.setDate(date.getDate() + days)
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

export default function App() {
  const [token, setToken] = useState(() => import.meta.env.DEV ? 'dev' : localStorage.getItem('token'))
  const [page, setPage] = useState('home')
  const [habits, setHabits] = useState([])
  const [habitCompletions, setHabitCompletions] = useState({})
  const [todos, setTodos] = useState([])
  const [graphData, setGraphData] = useState({})
  const [loading, setLoading] = useState(true)
  const [dayStart, setDayStart] = useState({ hour: 0, minute: 0 })
  const [pullDistance, setPullDistance] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const touchStartY = useRef(0)
  const pulling = useRef(false)

  const todayStr = getLogicalToday(dayStart.hour, dayStart.minute)

  function handleLogin(newToken) {
    localStorage.setItem('token', newToken)
    setToken(newToken)
  }

  function handleLogout() {
    localStorage.removeItem('token')
    setToken(null)
  }

  // ── Data fetching ──────────────────────────────────────────────────────────
  const fetchAll = useCallback(async () => {
    setLoading(true)
    try {
      const [habitsRes, completionsRes, todosRes, graphRes, settingsRes] = await Promise.all([
        apiFetch('/api/habits'),
        apiFetch('/api/habit-completions'),
        apiFetch(`/api/todos?from=${addDays(todayStr, -365)}&to=${addDays(todayStr, 13)}`),
        apiFetch('/api/graph-data'),
        apiFetch('/api/notification-settings'),
      ])

      if (habitsRes.ok) setHabits(await habitsRes.json())
      if (completionsRes.ok) setHabitCompletions(await completionsRes.json())
      if (todosRes.ok) setTodos(await todosRes.json())
      if (graphRes.ok) setGraphData(await graphRes.json())
      if (settingsRes.ok) {
        const s = await settingsRes.json()
        setDayStart({ hour: s.day_start_hour ?? 0, minute: s.day_start_minute ?? 0 })
      }
    } catch {
      // Network error — leave state as-is
    } finally {
      setLoading(false)
    }
  }, [todayStr])

  useEffect(() => {
    if (token) fetchAll()
  }, [token, fetchAll])

  useEffect(() => {
    if (!token || page !== 'home') return

    const THRESHOLD = 80

    function onTouchStart(e) {
      if (window.scrollY === 0) {
        touchStartY.current = e.touches[0].clientY
        pulling.current = true
      }
    }

    function onTouchMove(e) {
      if (!pulling.current) return
      const dist = Math.max(0, e.touches[0].clientY - touchStartY.current)
      if (dist > 0) setPullDistance(Math.min(dist, THRESHOLD * 1.5))
    }

    function onTouchEnd() {
      if (!pulling.current) return
      pulling.current = false
      if (pullDistance >= THRESHOLD) {
        setRefreshing(true)
        fetchAll().finally(() => {
          setRefreshing(false)
          setPullDistance(0)
        })
      } else {
        setPullDistance(0)
      }
    }

    window.addEventListener('touchstart', onTouchStart, { passive: true })
    window.addEventListener('touchmove', onTouchMove, { passive: true })
    window.addEventListener('touchend', onTouchEnd)
    return () => {
      window.removeEventListener('touchstart', onTouchStart)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('touchend', onTouchEnd)
    }
  }, [token, page, pullDistance, fetchAll])

  useEffect(() => {
    if (!token) return
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('/sw.js').then(() => registerPush())
    }
  }, [token])

  // ── Streak helper ──────────────────────────────────────────────────────────
  const getStreak = useCallback(
    (habitId) => {
      let streak = 0
      const d = new Date()
      while (true) {
        const yyyy = d.getFullYear()
        const mm = String(d.getMonth() + 1).padStart(2, '0')
        const dd = String(d.getDate()).padStart(2, '0')
        const dateStr = `${yyyy}-${mm}-${dd}`
        const ids = habitCompletions[dateStr] || []
        if (ids.includes(habitId)) {
          streak++
          d.setDate(d.getDate() - 1)
        } else {
          break
        }
      }
      return streak
    },
    [habitCompletions]
  )

  // ── Habit handlers ─────────────────────────────────────────────────────────
  const handleAddHabit = useCallback(async (name) => {
    const newHabit = {
      id: `h_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      name: name.trim(),
      created_at: new Date().toISOString(),
    }
    // Optimistic update
    setHabits((prev) => [...prev, newHabit])
    try {
      await apiFetch('/api/habits', {
        method: 'POST',
        body: JSON.stringify(newHabit),
      })
    } catch {
      // Rollback on failure
      setHabits((prev) => prev.filter((h) => h.id !== newHabit.id))
    }
  }, [])

  const handleDeleteHabit = useCallback(async (habitId) => {
    setHabits((prev) => prev.filter((h) => h.id !== habitId))
    // Remove from completions optimistically
    setHabitCompletions((prev) => {
      const updated = {}
      for (const [date, ids] of Object.entries(prev)) {
        const filtered = ids.filter((id) => id !== habitId)
        if (filtered.length > 0) updated[date] = filtered
      }
      return updated
    })
    try {
      await apiFetch(`/api/habits/${habitId}`, { method: 'DELETE' })
      // Refresh graph data after delete (cascade removes completions)
      const graphRes = await apiFetch('/api/graph-data')
      if (graphRes.ok) setGraphData(await graphRes.json())
    } catch {
      // Re-fetch to restore consistent state
      fetchAll()
    }
  }, [fetchAll])

  const handleToggleHabit = useCallback(async (habitId, date) => {
    const existing = habitCompletions[date] || []
    const alreadyDone = existing.includes(habitId)

    // Optimistic update
    setHabitCompletions((prev) => {
      const cur = prev[date] || []
      const updated = alreadyDone ? cur.filter((id) => id !== habitId) : [...cur, habitId]
      return { ...prev, [date]: updated }
    })

    // Update graph data optimistically
    setGraphData((prev) => {
      const current = prev[date] || 0
      return { ...prev, [date]: alreadyDone ? Math.max(0, current - 1) : current + 1 }
    })

    try {
      if (alreadyDone) {
        await apiFetch(`/api/habit-completions/${habitId}/${date}`, { method: 'DELETE' })
      } else {
        await apiFetch(`/api/habit-completions/${habitId}/${date}`, { method: 'POST' })
      }
    } catch {
      // Rollback
      setHabitCompletions((prev) => {
        const cur = prev[date] || []
        const reverted = alreadyDone ? [...cur, habitId] : cur.filter((id) => id !== habitId)
        return { ...prev, [date]: reverted }
      })
      setGraphData((prev) => {
        const current = prev[date] || 0
        return { ...prev, [date]: alreadyDone ? current + 1 : Math.max(0, current - 1) }
      })
    }
  }, [habitCompletions])

  // ── Todo handlers ──────────────────────────────────────────────────────────
  const handleAddTodo = useCallback(async (text, date) => {
    const newTodo = {
      id: `t_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      date,
      text: text.trim(),
      completed: false,
    }
    // Optimistic update
    setTodos((prev) => [...prev, newTodo])
    try {
      await apiFetch('/api/todos', {
        method: 'POST',
        body: JSON.stringify({ id: newTodo.id, date: newTodo.date, text: newTodo.text }),
      })
    } catch {
      setTodos((prev) => prev.filter((t) => t.id !== newTodo.id))
    }
  }, [])

  const handleDeleteTodo = useCallback(async (todoId) => {
    const removed = todos.find((t) => t.id === todoId)
    setTodos((prev) => prev.filter((t) => t.id !== todoId))
    // Update graph if the todo was completed
    if (removed && removed.completed) {
      setGraphData((prev) => {
        const date = removed.date
        return { ...prev, [date]: Math.max(0, (prev[date] || 0) - 1) }
      })
    }
    try {
      await apiFetch(`/api/todos/${todoId}`, { method: 'DELETE' })
    } catch {
      if (removed) setTodos((prev) => [...prev, removed])
    }
  }, [todos])

  const handleToggleTodo = useCallback(async (todoId) => {
    const todo = todos.find((t) => t.id === todoId)
    if (!todo) return
    const nowCompleted = !todo.completed

    // Optimistic update
    setTodos((prev) =>
      prev.map((t) => (t.id === todoId ? { ...t, completed: nowCompleted } : t))
    )
    setGraphData((prev) => {
      const date = todo.date
      const current = prev[date] || 0
      return { ...prev, [date]: nowCompleted ? current + 1 : Math.max(0, current - 1) }
    })

    try {
      await apiFetch(`/api/todos/${todoId}`, {
        method: 'PATCH',
        body: JSON.stringify({ completed: nowCompleted }),
      })
    } catch {
      // Rollback
      setTodos((prev) =>
        prev.map((t) => (t.id === todoId ? { ...t, completed: todo.completed } : t))
      )
      setGraphData((prev) => {
        const date = todo.date
        const current = prev[date] || 0
        return { ...prev, [date]: nowCompleted ? Math.max(0, current - 1) : current + 1 }
      })
    }
  }, [todos])

  // Move overdue todos to a new date (today). Optimistic; rolls back any
  // todo whose update fails.
  const handleRescheduleTodos = useCallback(async (todoIds, date) => {
    const previous = new Map(
      todos.filter((t) => todoIds.includes(t.id)).map((t) => [t.id, t.date])
    )
    if (previous.size === 0) return
    setTodos((prev) =>
      prev.map((t) => (previous.has(t.id) ? { ...t, date } : t))
    )
    const results = await Promise.allSettled(
      [...previous.keys()].map((todoId) =>
        apiFetch(`/api/todos/${todoId}`, {
          method: 'PATCH',
          body: JSON.stringify({ date }),
        })
      )
    )
    const failed = [...previous.keys()].filter(
      (_, i) => results[i].status === 'rejected'
    )
    if (failed.length > 0) {
      setTodos((prev) =>
        prev.map((t) =>
          failed.includes(t.id) ? { ...t, date: previous.get(t.id) } : t
        )
      )
    }
  }, [todos])

  // ── Render ─────────────────────────────────────────────────────────────────
  if (!token) {
    return <Login onLogin={handleLogin} />
  }

  if (page === 'settings') {
    return <Settings onBack={() => setPage('home')} />
  }

  // Build todos map grouped by date (TodoList expects { [date]: [todo, ...] } shape)
  const todosMap = todos.reduce((acc, todo) => {
    if (!acc[todo.date]) acc[todo.date] = []
    acc[todo.date].push(todo)
    return acc
  }, {})

  const THRESHOLD = 80

  return (
    <div className="app">
      {pullDistance > 0 && (
        <div
          className="pull-indicator"
          style={{ height: pullDistance, opacity: Math.min(pullDistance / THRESHOLD, 1) }}
        >
          <div className={`pull-spinner${refreshing || pullDistance >= THRESHOLD ? ' active' : ''}`} />
        </div>
      )}
      <header className="app-header">
        <div className="header-inner">
          <div className="header-logo">
            <span className="header-icon">◆</span>
            <span className="header-title">tempo</span>
          </div>
          <div className="header-right">
            <div className="header-date">
              {new Date().toLocaleDateString('en-US', {
                weekday: 'long',
                month: 'long',
                day: 'numeric',
                year: 'numeric',
              })}
            </div>
            <button className="logout-btn" onClick={() => setPage('settings')} title="Settings">
              Settings
            </button>
            <button className="logout-btn" onClick={handleLogout} title="Sign out">
              Sign out
            </button>
          </div>
        </div>
      </header>

      <main className="app-main">
        {loading ? (
          <div className="loading-state">
            <div className="loading-spinner" />
            <span>Loading your data…</span>
          </div>
        ) : (
          <>
            <section className="graph-section">
              <div className="section-header">
                <h2 className="section-title">Activity</h2>
                <span className="section-subtitle">Last 52 weeks</span>
              </div>
              <div className="card graph-card">
                <ContributionGraph completionData={graphData} />
              </div>
            </section>

            <div className="trackers-grid">
              <HabitTracker
                habits={habits}
                habitCompletions={habitCompletions}
                today={todayStr}
                onToggleHabit={handleToggleHabit}
                onAddHabit={handleAddHabit}
                onDeleteHabit={handleDeleteHabit}
                getStreak={getStreak}
              />
              <TodoList
                todos={todosMap}
                today={todayStr}
                onToggleTodo={(todoId) => handleToggleTodo(todoId)}
                onAddTodo={handleAddTodo}
                onDeleteTodo={(todoId) => handleDeleteTodo(todoId)}
                onRescheduleTodo={(todoId, date) => handleRescheduleTodos([todoId], date)}
                onRescheduleAllOverdue={(todoIds, date) => handleRescheduleTodos(todoIds, date)}
              />
            </div>
          </>
        )}
      </main>
    </div>
  )
}
