import { createServer } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Server } from 'socket.io'

const PORT = Number(process.env.PORT || 3001)
const DIST_DIR = path.join(process.cwd(), 'dist')
const TURN_SECONDS = 30
const MIN_PLAYERS = 3
const MIN_HUMANS_WITH_COMPUTER = 2
const COMPUTER_PLAYER_ID = 'computer-player'
const COMPUTER_PLAYER_NAME = 'Computer Player'
const SCORE_FILE = process.env.SCORE_FILE || path.join(process.cwd(), 'data', 'scores.json')
const RECENT_WINNER_LIMIT = 12
const CHAT_LIMIT = 40
const ROOM_CODE_LENGTH = 5
const DEFAULT_MUSIC = {
  title: 'Reggaeton Espanol',
  embedUrl: 'https://www.youtube.com/embed/kJQP7kiw5Fk?autoplay=1&list=RDkJQP7kiw5Fk',
  source: 'https://www.youtube.com/watch?v=kJQP7kiw5Fk',
}
const PLAYER_ICONS = ['crown', 'sparkles', 'flame', 'heart', 'shield', 'club', 'star', 'sun', 'bolt', 'diamond', 'moon', 'gem']
const PLAYER_COLORS = ['gold', 'green', 'red', 'blue', 'purple', 'teal', 'rose', 'slate']
const ROOM_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
}

const suits = [
  { id: 'oros', name: 'Coins', symbol: 'coin', color: 'gold' },
  { id: 'copas', name: 'Cups', symbol: 'cup', color: 'red' },
  { id: 'espadas', name: 'Swords', symbol: 'sword', color: 'steel' },
  { id: 'bastos', name: 'Clubs', symbol: 'club', color: 'green' },
]

const ranks = [
  { value: 3, label: '3', strength: 1 },
  { value: 4, label: '4', strength: 2 },
  { value: 5, label: '5', strength: 3 },
  { value: 6, label: '6', strength: 4 },
  { value: 7, label: '7', strength: 5 },
  { value: 8, label: '8', strength: 6 },
  { value: 9, label: '9', strength: 7 },
  { value: 10, label: '10', strength: 8 },
  { value: 11, label: '11', strength: 9 },
  { value: 12, label: '12', strength: 10 },
  { value: 1, label: '1', strength: 11 },
  { value: 2, label: '2', strength: 12 },
]

function loadScores() {
  try {
    const saved = JSON.parse(fs.readFileSync(SCORE_FILE, 'utf8'))
    if (saved.rooms) return saved
    return {
      rooms: {
        TABLE: {
          winners: saved.winners || {},
          recentWinners: saved.recentWinners || [],
          round: Number(saved.round) || 0,
        },
      },
    }
  } catch {
    return { rooms: {} }
  }
}

const savedScores = loadScores()

const rooms = new Map()
let state = getRoom('TABLE')

function normalizeRoomCode(rawCode = '') {
  return String(rawCode || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 12)
}

function randomRoomCode() {
  let code = ''
  for (let index = 0; index < ROOM_CODE_LENGTH; index += 1) {
    code += ROOM_CHARS[Math.floor(Math.random() * ROOM_CHARS.length)]
  }
  return code
}

function roomScore(code) {
  return savedScores.rooms?.[code] || { winners: {}, recentWinners: [], round: 0 }
}

function createRoomState(code) {
  const score = roomScore(code)
  return {
    code,
    phase: 'lobby',
    players: [],
    pile: [],
    pileOwnerId: null,
    currentTurnId: null,
    turnStartedAt: null,
    paused: false,
    pausedAt: null,
    passCount: 0,
    finishOrder: [],
    round: Number(score.round) || 0,
    winners: Object.assign(Object.create(null), score.winners),
    recentWinners: score.recentWinners || [],
    skipNotice: null,
    pileNotice: null,
    alertNotice: null,
    endRoundVotes: [],
    readyNextRoundIds: [],
    exchange: null,
    playerActivities: {},
    pendingRejoins: [],
    music: {
      ...DEFAULT_MUSIC,
      updatedAt: Date.now(),
    },
    chat: [],
    log: [`Room ${code} is ready. Scan or enter the room code to join.`],
    computerTurnTimer: null,
  }
}

function getRoom(rawCode) {
  let code = normalizeRoomCode(rawCode)
  if (!code) {
    do {
      code = randomRoomCode()
    } while (rooms.has(code) || savedScores.rooms?.[code])
  }
  if (!rooms.has(code)) rooms.set(code, createRoomState(code))
  return rooms.get(code)
}

function saveRoomScore(room) {
  savedScores.rooms[room.code] = {
    round: room.round,
    winners: room.winners,
    recentWinners: room.recentWinners,
  }
  try {
    fs.mkdirSync(path.dirname(SCORE_FILE), { recursive: true })
    fs.writeFileSync(`${SCORE_FILE}.tmp`, JSON.stringify(savedScores, null, 2))
    fs.renameSync(`${SCORE_FILE}.tmp`, SCORE_FILE)
  } catch (error) {
    console.error('Could not save room scores:', error.message)
  }
}

function lanAddress() {
  for (const iface of Object.values(os.networkInterfaces())) {
    for (const details of iface || []) {
      if (details.family === 'IPv4' && !details.internal) return details.address
    }
  }
  return 'localhost'
}

function publicBaseUrl() {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '')
  if (process.env.APP_URL) return process.env.APP_URL.replace(/\/$/, '')
  if (process.env.RAILWAY_PUBLIC_DOMAIN) return `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
  return `http://${lanAddress()}:5173`
}

function serveStatic(req, res) {
  if (req.url?.startsWith('/socket.io/')) return
  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('El Presidente realtime server is running. Build the client with npm run build for production hosting.')
    return
  }

  const url = new URL(req.url || '/', 'http://localhost')
  let pathname
  try {
    pathname = decodeURIComponent(url.pathname)
  } catch {
    res.writeHead(400).end()
    return
  }
  const normalizedPath = path.normalize(pathname).replace(/^(\.\.[/\\])+/, '')
  const requestedPath = path.join(DIST_DIR, normalizedPath === '/' ? 'index.html' : normalizedPath)
  const indexPath = path.join(DIST_DIR, 'index.html')
  const filePath = requestedPath.startsWith(DIST_DIR + path.sep) && fs.existsSync(requestedPath) && fs.statSync(requestedPath).isFile()
    ? requestedPath
    : pathname === '/join' || pathname === '/join/' ? indexPath : null
  if (!filePath || !fs.existsSync(filePath)) {
    res.writeHead(404).end()
    return
  }
  const ext = path.extname(filePath)

  res.writeHead(200, { 'content-type': mimeTypes[ext] || 'application/octet-stream' })
  fs.createReadStream(filePath).pipe(res)
}

function createDeck() {
  return suits.flatMap((suit) =>
    ranks.map((rank) => ({
      id: `${rank.value}-${suit.id}`,
      rank: rank.value,
      rankLabel: rank.label,
      strength: rank.value === 2 && suit.id === 'oros' ? rank.strength + 1 : rank.strength,
      suit: suit.id,
      suitName: suit.name,
      suitSymbol: suit.symbol,
      suitColor: suit.color,
    })),
  )
}

function shuffle(cards) {
  const deck = [...cards]
  for (let i = deck.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[deck[i], deck[j]] = [deck[j], deck[i]]
  }
  return deck
}

function sortHand(hand) {
  return [...hand].sort((a, b) => a.strength - b.strength || a.suit.localeCompare(b.suit))
}

function publicPlayer(player) {
  return {
    id: player.id,
    name: player.name,
    icon: player.icon || 'star',
    color: player.color || 'gold',
    role: player.role || 'neutral',
    handCount: player.hand.length,
    connected: player.connected,
    finishedAt: player.finishedAt,
    wins: state.winners[player.name] || 0,
    isComputer: Boolean(player.isComputer),
    isSpectator: Boolean(player.isSpectator),
  }
}

function scoreSummary() {
  const [topName, topWins = 0] =
    Object.entries(state.winners).sort(([, winsA], [, winsB]) => Number(winsB) - Number(winsA))[0] || []
  const lastPresident = state.recentWinners[0] || null
  return {
    lastPresident,
    topWinner: topName ? { name: topName, wins: topWins } : null,
  }
}

function tableState() {
  const currentPlayer = state.players.find((p) => p.id === state.currentTurnId)
  const endRoundVoters = state.players.filter(
    (player) => !player.isComputer && !player.isSpectator && player.connected && !player.finishedAt,
  )
  const activeEndRoundVotes = state.endRoundVotes.filter((playerId) => endRoundVoters.some((player) => player.id === playerId))
  return {
    roomCode: state.code,
    phase: state.phase,
    players: state.players.map(publicPlayer),
    pile: state.pile,
    currentTurnId: state.currentTurnId,
    currentPlayerName: currentPlayer?.name || null,
    turnStartedAt: state.turnStartedAt,
    turnSeconds: TURN_SECONDS,
    paused: Boolean(state.paused),
    pausedAt: state.pausedAt,
    passCount: state.passCount,
    finishOrder: state.finishOrder,
    round: state.round,
    recentWinners: state.recentWinners,
    scoreSummary: scoreSummary(),
    skipNotice: state.skipNotice,
    pileNotice: state.pileNotice,
    alertNotice: state.alertNotice,
    exchange: state.exchange
      ? {
          presidentId: state.exchange.presidentId,
          presidentName: state.players.find((player) => player.id === state.exchange.presidentId)?.name || 'President',
          foolId: state.exchange.foolId,
          foolName: state.players.find((player) => player.id === state.exchange.foolId)?.name || 'Fool',
          presidentReady: Boolean(state.exchange.presidentCardId),
          foolReady: Boolean(state.exchange.foolCardId),
        }
      : null,
    endRoundVotes: activeEndRoundVotes.length,
    endRoundVoteTarget: Math.max(1, Math.floor(endRoundVoters.length / 2) + 1),
    readyNextRoundCount: state.readyNextRoundIds.filter((playerId) => humanPlayers().some((player) => player.id === playerId)).length,
    readyNextRoundTarget: humanPlayers().length,
    playerActivities: playerActivities(),
    pendingRejoins: state.pendingRejoins.map((request) => ({
      id: request.id,
      playerName: request.playerName,
      requestedAt: request.requestedAt,
    })),
    music: state.music,
    chat: state.chat.slice(-CHAT_LIMIT),
    log: state.log.slice(-8).reverse(),
    joinUrl: `${publicBaseUrl()}/join?room=${state.code}`,
  }
}

function playerState(player) {
  return {
    ...tableState(),
    selfId: player?.id || null,
    selfName: player?.name || '',
    selfSpectator: Boolean(player?.isSpectator),
    selfVotedEndRound: Boolean(player && state.endRoundVotes.includes(player.id)),
    selfReadyNextRound: Boolean(player && state.readyNextRoundIds.includes(player.id)),
    hand: player && !player.isSpectator ? sortHand(player.hand) : [],
  }
}

function activePlayers() {
  return state.players.filter((player) => !player.finishedAt && !player.isSpectator)
}

function humanPlayers() {
  return state.players.filter((player) => !player.isComputer && !player.isSpectator && player.connected)
}

function endRoundVotingPlayers() {
  return state.players.filter((player) => !player.isComputer && !player.isSpectator && player.connected && !player.finishedAt)
}

function playerActivities() {
  const now = Date.now()
  const activities = Object.entries(state.playerActivities || {})
    .filter(([, activity]) => now - activity.at < 4500)
    .map(([playerId, activity]) => ({ playerId, ...activity }))
  if (state.phase === 'playing' && state.currentTurnId && !activities.some((activity) => activity.playerId === state.currentTurnId)) {
    activities.push({ playerId: state.currentTurnId, type: 'thinking', text: 'Thinking...', at: now })
  }
  return activities
}

function randomFrom(items) {
  return items[Math.floor(Math.random() * items.length)]
}

function setPlayerActivity(player, type, text = '') {
  if (!player || player.isComputer) return
  const labels = {
    thinking: 'Thinking...',
    typing: 'Typing...',
    selecting: 'Selecting a card...',
    ready: 'Ready!',
    exchanging: 'Choosing exchange...',
    passed: randomFrom(['Passing.', 'Nope, pass.', 'Saving these.', 'Not this time.']),
    skipped: randomFrom(['lol', 'Too slow!', 'Skip!', 'Next one waits.', 'Gotcha.']),
    oneCard: randomFrom(['One card left!', 'Almost out!', 'Down to one.', 'Final card.']),
  }
  state.playerActivities[player.id] = {
    type,
    text: text || labels[type] || 'Thinking...',
    at: Date.now(),
  }
}

function announceAlert(kind, player, message) {
  state.alertNotice = {
    kind,
    message,
    playerId: player?.id || null,
    playerName: player?.name || 'Player',
    announcedAt: Date.now(),
  }
  state.log.push(message)
}

function removePendingRejoin(requestId) {
  state.pendingRejoins = state.pendingRejoins.filter((request) => request.id !== requestId)
}

function removePendingRejoinForPlayer(playerId) {
  for (const request of state.pendingRejoins) {
    if (request.playerId === playerId) {
      io.to(request.id).emit('rejoinDeclined', {
        roomCode: state.code,
        error: 'This rejoin request is no longer active. Try joining again.',
      })
    }
  }
  state.pendingRejoins = state.pendingRejoins.filter((request) => request.playerId !== playerId && request.id !== playerId)
}

function playerIdentity(rawIdentity = {}) {
  const identity = rawIdentity && typeof rawIdentity === 'object' ? rawIdentity : {}
  return {
    icon: PLAYER_ICONS.includes(identity.icon) ? identity.icon : 'star',
    color: PLAYER_COLORS.includes(identity.color) ? identity.color : 'gold',
  }
}

function youtubeEmbedFromInput(rawInput) {
  const source = String(rawInput || '').trim()
  if (!source) return null
  const directId = source.match(/^[a-zA-Z0-9_-]{11}$/)?.[0]
  if (directId) {
    return {
      embedUrl: `https://www.youtube.com/embed/${directId}?autoplay=1&list=RD${directId}`,
      source: `https://www.youtube.com/watch?v=${directId}`,
    }
  }

  try {
    const url = new URL(source)
    if (!/(^|\.)youtu\.be$|(^|\.)youtube\.com$|(^|\.)youtube-nocookie\.com$/.test(url.hostname)) return null
    const playlistId = url.searchParams.get('list')
    if (playlistId && /^[a-zA-Z0-9_-]+$/.test(playlistId)) {
      return {
        embedUrl: `https://www.youtube.com/embed/videoseries?autoplay=1&list=${playlistId}`,
        source,
      }
    }
    let videoId = ''
    if (url.hostname.includes('youtu.be')) {
      videoId = url.pathname.split('/').filter(Boolean)[0] || ''
    } else if (url.pathname.startsWith('/shorts/')) {
      videoId = url.pathname.split('/').filter(Boolean)[1] || ''
    } else if (url.pathname.startsWith('/embed/')) {
      videoId = url.pathname.split('/').filter(Boolean)[1] || ''
    } else {
      videoId = url.searchParams.get('v') || ''
    }
    if (!/^[a-zA-Z0-9_-]{11}$/.test(videoId)) return null
    return {
      embedUrl: `https://www.youtube.com/embed/${videoId}?autoplay=1&list=RD${videoId}`,
      source,
    }
  } catch {
    return null
  }
}

function removeComputerPlayer() {
  state.players = state.players.filter((player) => !player.isComputer)
}

function reconcileComputerPlayer() {
  if (state.phase === 'playing') return
  if (humanPlayers().length >= MIN_PLAYERS && state.players.some((player) => player.isComputer)) {
    removeComputerPlayer()
    state.log.push(`${COMPUTER_PLAYER_NAME} left the table for a full human game.`)
  }
}

function ensureComputerPlayer() {
  if (humanPlayers().length !== MIN_HUMANS_WITH_COMPUTER) return
  if (state.players.some((player) => player.isComputer)) return

  state.players.push({
    id: COMPUTER_PLAYER_ID,
    name: COMPUTER_PLAYER_NAME,
    icon: 'bot',
    color: 'teal',
    role: 'neutral',
    hand: [],
    connected: true,
    finishedAt: null,
    isSpectator: false,
    isComputer: true,
  })
  state.log.push(`${COMPUTER_PLAYER_NAME} joined as the third seat.`)
}

function nextTurn(afterId = state.currentTurnId, skipNext = false) {
  const active = activePlayers()
  if (active.length <= 1) {
    endRound()
    return
  }
  const fullIndex = state.players.findIndex((player) => player.id === afterId)
  let skippedPlayer = null
  for (let offset = 1; offset <= state.players.length; offset += 1) {
    const next = state.players[(fullIndex + offset + state.players.length) % state.players.length]
    if (next && !next.finishedAt && !next.isSpectator) {
      if (skipNext && !skippedPlayer) {
        skippedPlayer = next
        state.skipNotice = {
          playerId: next.id,
          playerName: next.name,
          skippedAt: Date.now(),
        }
        const skipper = state.players.find((player) => player.id === afterId)
        setPlayerActivity(skipper, 'skipped')
        state.log.push(`${next.name} was skipped by a matching rank.`)
        continue
      }
      state.currentTurnId = next.id
      state.turnStartedAt = Date.now()
      return
    }
  }
}

function playerAfterIndex(index) {
  if (!state.players.length) return null
  for (let offset = 0; offset < state.players.length; offset += 1) {
    const next = state.players[(index + offset + state.players.length) % state.players.length]
    if (next && !next.finishedAt && !next.isSpectator) return next
  }
  return null
}

function removePlayerFromRoom(playerId, reason = 'removed from the room') {
  const removedIndex = state.players.findIndex((player) => player.id === playerId)
  if (removedIndex < 0) return null
  const [player] = state.players.splice(removedIndex, 1)
  state.endRoundVotes = state.endRoundVotes.filter((id) => id !== player.id)
  state.readyNextRoundIds = state.readyNextRoundIds.filter((id) => id !== player.id)
  delete state.playerActivities[player.id]
  removePendingRejoinForPlayer(player.id)
  if (state.pileOwnerId === player.id) clearPile('Pile cleared after a player left.')
  if (state.exchange && (state.exchange.presidentId === player.id || state.exchange.foolId === player.id)) {
    state.exchange = null
    if (state.players.length) startPlayingRound(playerAfterIndex(removedIndex) || state.players[0], 'Exchange canceled after a player left.')
  }
  if (state.currentTurnId === player.id) {
    const next = playerAfterIndex(removedIndex)
    if (next) {
      state.currentTurnId = next.id
      state.turnStartedAt = Date.now()
    } else {
      state.currentTurnId = null
      state.turnStartedAt = null
    }
  }
  if (state.phase === 'playing' && activePlayers().length <= 1) endRound()
  state.log.push(`${player.name} ${reason}.`)
  return player
}

function clearPile(reason) {
  if (state.pile.length) state.log.push(reason)
  state.pile = []
  state.pileOwnerId = null
  state.passCount = 0
}

function announcePileLead(player, reason = 'Pile cleared') {
  if (!player || state.phase !== 'playing') return
  const message = `${reason}. ${player.name} starts.`
  state.pileNotice = {
    message,
    playerId: player.id,
    playerName: player.name,
    announcedAt: Date.now(),
  }
  state.log.push(message)
}

function legalCardsFor(player) {
  if (!state.pile.length) return sortHand(player.hand)
  const topStrength = state.pile[0].strength
  return sortHand(player.hand).filter((card) => card.strength >= topStrength)
}

function legalCardGroupsFor(player) {
  const requiredCount = state.pile.length || 1
  const legalCards = legalCardsFor(player)
  const groups = new Map()
  for (const card of legalCards) {
    groups.set(card.rank, [...(groups.get(card.rank) || []), card])
  }
  const closer = sortHand(player.hand).find(isPileCloser)
  const plays = [...groups.values()].filter((cards) => cards.length >= requiredCount).map((cards) => cards.slice(0, requiredCount))
  if (closer && !plays.some((cards) => cards.includes(closer))) plays.push([closer])
  return plays
}

function isPileCloser(card) {
  return card.rank === 2 && card.suit === 'oros'
}

function isThreeOfCoins(card) {
  return card.rank === 3 && card.suit === 'oros'
}

function weakestCard(hand) {
  return sortHand(hand)[0] || null
}

function strongestCard(hand) {
  return [...sortHand(hand)].reverse()[0] || null
}

function requiredExchangeCard(player) {
  if (!state.exchange || !player) return null
  if (player.id === state.exchange.presidentId) return weakestCard(player.hand)
  if (player.id === state.exchange.foolId) return strongestCard(player.hand)
  return null
}

function maybeSelectComputerExchangeCards() {
  if (!state.exchange) return
  const president = state.players.find((player) => player.id === state.exchange.presidentId)
  const fool = state.players.find((player) => player.id === state.exchange.foolId)
  if (president?.isComputer) state.exchange.presidentCardId = requiredExchangeCard(president)?.id || null
  if (fool?.isComputer) state.exchange.foolCardId = requiredExchangeCard(fool)?.id || null
}

function startPlayingRound(leader, reason) {
  state.phase = 'playing'
  state.currentTurnId = leader?.id || state.players[0]?.id || null
  state.turnStartedAt = Date.now()
  state.paused = false
  state.pausedAt = null
  const leaderName = leader?.name || state.players[0]?.name || 'First player'
  state.log.push(reason || `Round ${state.round} started. ${leaderName} leads.`)
}

function finishExchangeIfReady() {
  if (!state.exchange?.presidentCardId || !state.exchange?.foolCardId) return false
  const president = state.players.find((player) => player.id === state.exchange.presidentId)
  const fool = state.players.find((player) => player.id === state.exchange.foolId)
  if (!president || !fool) return false
  const presidentCard = president.hand.find((card) => card.id === state.exchange.presidentCardId)
  const foolCard = fool.hand.find((card) => card.id === state.exchange.foolCardId)
  if (!presidentCard || !foolCard) return false

  president.hand = sortHand([...president.hand.filter((card) => card.id !== presidentCard.id), foolCard])
  fool.hand = sortHand([...fool.hand.filter((card) => card.id !== foolCard.id), presidentCard])
  state.log.push(`${president.name} gave their weakest card to ${fool.name}. ${fool.name} gave their strongest card to ${president.name}.`)
  state.exchange = null
  startPlayingRound(fool, `${fool.name} starts as Fool.`)
  return true
}

function playCards(player, cards) {
  const previousPile = state.pile
  const cardIds = new Set(cards.map((card) => card.id))
  const closesPile = cards.some(isPileCloser)
  const skipNext = Boolean(previousPile.length && !closesPile && cards[0].rank === previousPile[0].rank)
  player.hand = player.hand.filter((item) => !cardIds.has(item.id))
  state.pile = cards
  state.pileOwnerId = player.id
  state.passCount = 0
  state.pileNotice = null
  state.alertNotice = null
  state.log.push(`${player.name} played ${cards.map((card) => `${card.rankLabel} of ${card.suitName}`).join(', ')}.`)
  const cardsLeft = player.hand.length
  if (cardsLeft === 1) {
    announceAlert('one-card', player, `${player.name} has 1 card left!`)
    setPlayerActivity(player, 'oneCard')
  }
  if (closesPile) {
    clearPile(`${player.name} placed 2 of Coins and cleared the pack.`)
    if (player.hand.length) announcePileLead(player, `${player.name} placed 2 of Coins and cleared the pack`)
  }
  if (!player.hand.length) {
    player.finishedAt = state.finishOrder.length + 1
    state.finishOrder.push(player.name)
    state.log.push(`${player.name} went out in position ${player.finishedAt}.`)
    clearPile('Pile cleared after a player went out.')
  }
  return { closesPile, skipNext, wentOut: Boolean(player.finishedAt) }
}

function passPlayer(player, reason = 'passed') {
  state.passCount += 1
  announceAlert('pass', player, `${player.name} ${reason === 'passed' ? 'has passed' : reason}.`)
  setPlayerActivity(player, 'passed')
  if (state.passCount >= Math.max(1, activePlayers().length - 1)) {
    const pileOwnerId = state.pileOwnerId
    clearPile('Everyone else passed. The pile is cleared.')
    const pileOwner = state.players.find((item) => item.id === pileOwnerId && !item.finishedAt)
    if (pileOwner) {
      state.currentTurnId = pileOwner.id
      state.turnStartedAt = Date.now()
      announcePileLead(pileOwner, 'Pile cleared')
      return { closed: true }
    }
  }
  return { closed: false }
}

function endRound(reason = '') {
  if (state.phase !== 'playing') return
  if (reason) state.log.push(reason)
  const remaining = activePlayers()
  for (const player of remaining) {
    if (!state.finishOrder.includes(player.name)) state.finishOrder.push(player.name)
    player.finishedAt = state.finishOrder.length
  }
  const winner = state.finishOrder[0]
  const fool = state.finishOrder[state.finishOrder.length - 1]
  state.players.forEach((player) => {
    if (player.name === winner) player.role = 'president'
    else if (player.name === fool) player.role = 'fool'
    else player.role = 'neutral'
  })
  if (winner) {
    state.winners[winner] = (state.winners[winner] || 0) + 1
    state.recentWinners = [
      {
        name: winner,
        round: state.round,
        wonAt: new Date().toISOString(),
        isComputer: Boolean(state.players.find((player) => player.name === winner)?.isComputer),
      },
      ...state.recentWinners,
    ].slice(0, RECENT_WINNER_LIMIT)
  }
  saveRoomScore(state)
  state.phase = 'finished'
  state.currentTurnId = null
  state.turnStartedAt = null
  state.paused = false
  state.pausedAt = null
  state.pileNotice = null
  state.alertNotice = null
  state.endRoundVotes = []
  state.readyNextRoundIds = []
  state.players.forEach((player) => {
    if (player.isSpectator && player.connected) player.isSpectator = false
  })
  state.log.push(`${winner || 'Nobody'} is El Presidente.`)
}

function dealRound({ randomizeOrder = false, starter = 'fool' } = {}) {
  for (const player of state.players) {
    if (!player.connected) removePendingRejoinForPlayer(player.id)
  }
  state.players = state.players.filter((player) => player.isComputer || player.connected)
  state.players.forEach((player) => {
    player.isSpectator = false
  })
  reconcileComputerPlayer()
  ensureComputerPlayer()
  const deck = shuffle(createDeck())
  state.round += 1
  state.phase = 'playing'
  state.pile = []
  state.pileOwnerId = null
  state.skipNotice = null
  state.pileNotice = null
  state.alertNotice = null
  state.paused = false
  state.pausedAt = null
  state.endRoundVotes = []
  state.readyNextRoundIds = []
  state.exchange = null
  state.passCount = 0
  state.finishOrder = []
  if (randomizeOrder) state.players = shuffle(state.players)
  state.players.forEach((player) => {
    player.hand = []
    player.finishedAt = null
  })
  deck.forEach((card, index) => {
    state.players[index % state.players.length].hand.push(card)
  })
  state.players.forEach((player) => {
    player.hand = sortHand(player.hand)
  })
  state.log.push(`Play order: ${state.players.map((player) => player.name).join(', ')}.`)
  if (starter === 'three-of-coins') {
    const threeOfCoinsPlayer = state.players.find((player) => player.hand.some(isThreeOfCoins))
    startPlayingRound(threeOfCoinsPlayer, `Round ${state.round} started. ${threeOfCoinsPlayer?.name || 'First player'} has the 3 of Coins and leads.`)
    return
  }

  const president = state.players.find((player) => player.role === 'president')
  const fool = state.players.find((player) => player.role === 'fool')
  if (president && fool && president.id !== fool.id) {
    state.phase = 'exchange'
    state.currentTurnId = null
    state.turnStartedAt = null
    state.exchange = {
      presidentId: president.id,
      foolId: fool.id,
      presidentCardId: null,
      foolCardId: null,
    }
    state.log.push(`${president.name} and ${fool.name} must exchange cards before the Fool starts.`)
    maybeSelectComputerExchangeCards()
    finishExchangeIfReady()
    return
  }

  startPlayingRound(fool || state.players[0], `${fool?.name || state.players[0]?.name || 'First player'} starts as Fool.`)
}

function emitAll() {
  io.to(state.code).emit('tableState', tableState())
  state.players.filter((player) => !player.isComputer).forEach((player) => {
    io.to(player.id).emit('playerState', playerState(player))
  })
  scheduleComputerTurn()
}

function emitPauseState() {
  io.to(state.code).emit('pauseState', {
    paused: Boolean(state.paused),
    pausedAt: state.pausedAt,
    turnStartedAt: state.turnStartedAt,
  })
}

function scheduleComputerTurn() {
  const player = state.phase === 'playing' && !state.paused
    ? state.players.find((item) => item.id === state.currentTurnId && item.isComputer && !item.finishedAt)
    : null
  if (player && state.computerTurnTimer && state.computerTurnStartedAt === state.turnStartedAt) return
  if (state.computerTurnTimer) {
    clearTimeout(state.computerTurnTimer)
    state.computerTurnTimer = null
  }
  if (!player) return

  const roomCode = state.code
  state.computerTurnStartedAt = state.turnStartedAt
  state.computerTurnTimer = setTimeout(() => {
    state = getRoom(roomCode)
    state.computerTurnTimer = null
    takeComputerTurn(player.id)
  }, 2000 + Math.random() * 2000)
}

function takeComputerTurn(playerId) {
  const player = state.players.find((item) => item.id === playerId)
  if (!player || !player.isComputer || state.phase !== 'playing' || state.paused || state.currentTurnId !== player.id || player.finishedAt) {
    return
  }

  const groups = legalCardGroupsFor(player)
  const pileRank = state.pile[0]?.rank
  const matching = groups.find((cards) => cards[0].rank === pileRank && !cards.some(isPileCloser))
  const higher = groups.find((cards) => cards[0].rank !== pileRank && !cards.some(isPileCloser))
  const cards = higher && matching && Math.random() < 0.15 ? matching : higher || matching || groups[0]
  let skipNextPlay = false
  if (cards) {
    const result = playCards(player, cards)
    skipNextPlay = result.skipNext
    if (result.closesPile && !player.finishedAt) {
      state.currentTurnId = player.id
      state.turnStartedAt = Date.now()
      emitAll()
      return
    }
  } else {
    const { closed } = passPlayer(player)
    if (closed) {
      emitAll()
      return
    }
  }
  const resultWentOut = cards ? Boolean(player.finishedAt) : false
  nextTurn(player.id, skipNextPlay)
  if (resultWentOut && state.phase === 'playing') {
    announcePileLead(state.players.find((item) => item.id === state.currentTurnId), 'Pile cleared')
  }
  emitAll()
}

const httpServer = createServer(serveStatic)
const io = new Server(httpServer, {
  cors: { origin: '*' },
})

function attachSocketToRoom(socket, rawCode) {
  const room = getRoom(rawCode)
  if (socket.data.roomCode && socket.data.roomCode !== room.code) socket.leave(socket.data.roomCode)
  socket.join(room.code)
  socket.data.roomCode = room.code
  state = room
  return room
}

function setRoomFromSocket(socket) {
  state = getRoom(socket.data.roomCode || 'TABLE')
  return state
}

io.on('connection', (socket) => {
  attachSocketToRoom(socket, socket.handshake.query?.room || 'TABLE')
  socket.emit('tableState', tableState())

  socket.on('watchRoom', (roomCode, reply) => {
    attachSocketToRoom(socket, roomCode || (socket.data.roomCode !== 'TABLE' ? socket.data.roomCode : ''))
    reply?.({ ok: true, roomCode: state.code })
    socket.emit('tableState', tableState())
  })

  socket.on('join', (payload, reply) => {
    attachSocketToRoom(socket, typeof payload === 'object' && payload ? payload.roomCode : socket.data.roomCode)
    const name = String(typeof payload === 'object' && payload ? payload.name : payload || '').trim().slice(0, 20)
    const identity = playerIdentity(payload)
    if (!name) {
      reply?.({ ok: false, error: 'Enter a name.' })
      return
    }
    const existing = state.players.find((player) => !player.isComputer && player.name.toLowerCase() === name.toLowerCase())
    if (existing) {
      if (existing.connected) {
        reply?.({ ok: false, error: 'That player is already seated.' })
        return
      }
      removePendingRejoin(socket.id)
      removePendingRejoinForPlayer(existing.id)
      state.pendingRejoins.push({
        id: socket.id,
        playerId: existing.id,
        playerName: existing.name,
        icon: identity.icon,
        color: identity.color,
        requestedAt: Date.now(),
      })
      state.log.push(`${existing.name} asked to rejoin room ${state.code}.`)
      reply?.({ ok: false, pending: true, error: 'Waiting for host approval.', roomCode: state.code })
    } else {
      const joinsAsSpectator = state.phase === 'playing' || state.phase === 'exchange'
      state.players.push({
        id: socket.id,
        name,
        icon: identity.icon,
        color: identity.color,
        role: 'neutral',
        hand: [],
        connected: true,
        finishedAt: null,
        isSpectator: joinsAsSpectator,
        isComputer: false,
      })
      state.log.push(joinsAsSpectator ? `${name} joined room ${state.code} as a spectator.` : `${name} joined room ${state.code}.`)
      reply?.({ ok: true, id: socket.id, roomCode: state.code, spectator: joinsAsSpectator })
    }
    reconcileComputerPlayer()
    emitAll()
  })

  socket.on('startGame', (reply) => {
    setRoomFromSocket(socket)
    if (state.phase !== 'lobby') {
      reply?.({ ok: false, error: 'A round is already in progress.' })
      return
    }
    if (humanPlayers().length < MIN_HUMANS_WITH_COMPUTER) {
      reply?.({ ok: false, error: 'At least two players need to join.' })
      return
    }
    dealRound({ randomizeOrder: state.phase === 'lobby', starter: 'three-of-coins' })
    reply?.({ ok: true })
    emitAll()
  })

  socket.on('resetLobby', () => {
    setRoomFromSocket(socket)
    if (state.computerTurnTimer) {
      clearTimeout(state.computerTurnTimer)
      state.computerTurnTimer = null
    }
    state.phase = 'lobby'
    state.players = []
    state.pile = []
    state.pileOwnerId = null
    state.skipNotice = null
    state.pileNotice = null
    state.alertNotice = null
    state.paused = false
    state.pausedAt = null
    state.endRoundVotes = []
    state.readyNextRoundIds = []
    state.exchange = null
    state.playerActivities = {}
    state.pendingRejoins = []
    state.currentTurnId = null
    state.turnStartedAt = null
    state.passCount = 0
    state.finishOrder = []
    state.chat = []
    state.log = [`Room ${state.code} reset. Scan or enter the room code to join again.`]
    io.to(state.code).emit('lobbyReset', { roomCode: state.code })
    emitAll()
  })

  socket.on('playCards', (cardIds, reply) => {
    setRoomFromSocket(socket)
    const player = state.players.find((item) => item.id === socket.id && !item.isComputer)
    if (state.paused) {
      reply?.({ ok: false, error: 'The game is paused.' })
      return
    }
    if (!player || player.isSpectator || state.phase !== 'playing' || state.currentTurnId !== player.id || player.finishedAt) {
      reply?.({ ok: false, error: 'It is not your turn.' })
      return
    }
    const ids = Array.isArray(cardIds) ? cardIds : []
    const uniqueIds = new Set(ids)
    if (uniqueIds.size !== ids.length) {
      reply?.({ ok: false, error: 'Choose each card only once.' })
      return
    }
    const selected = ids.map((id) => player.hand.find((card) => card.id === id)).filter(Boolean)
    if (!selected.length || selected.length !== ids.length) {
      reply?.({ ok: false, error: 'Choose cards from your hand.' })
      return
    }
    if (selected.some((card) => card.rank !== selected[0].rank)) {
      reply?.({ ok: false, error: 'Play cards of the same rank together.' })
      return
    }
    const closesPile = selected.some(isPileCloser)
    if (state.pile.length && !closesPile && selected.length !== state.pile.length) {
      reply?.({ ok: false, error: `Play ${state.pile.length} card${state.pile.length === 1 ? '' : 's'} to match the pile.` })
      return
    }
    if (state.pile.length && !closesPile && selected[0].strength < state.pile[0].strength) {
      reply?.({ ok: false, error: 'Play cards that match or beat the pile.' })
      return
    }
    const result = playCards(player, selected)
    reply?.({ ok: true })
    if (result.closesPile && !player.finishedAt) {
      state.currentTurnId = player.id
      state.turnStartedAt = Date.now()
    } else {
      nextTurn(player.id, result.skipNext)
      if (result.wentOut && state.phase === 'playing') {
        announcePileLead(state.players.find((item) => item.id === state.currentTurnId), 'Pile cleared')
      }
    }
    emitAll()
  })

  socket.on('voteEndRound', (reply) => {
    setRoomFromSocket(socket)
    const player = state.players.find((item) => item.id === socket.id && !item.isComputer)
    if (state.paused) {
      reply?.({ ok: false, error: 'The game is paused.' })
      return
    }
    if (!player || player.isSpectator || player.finishedAt || state.phase !== 'playing') {
      reply?.({ ok: false, error: 'Only active players can vote.' })
      return
    }
    if (!state.endRoundVotes.includes(player.id)) state.endRoundVotes.push(player.id)
    const voters = endRoundVotingPlayers()
    const target = Math.max(1, Math.floor(voters.length / 2) + 1)
    state.endRoundVotes = state.endRoundVotes.filter((playerId) => voters.some((voter) => voter.id === playerId))
    state.log.push(`${player.name} voted to end the round (${state.endRoundVotes.length}/${target}).`)
    if (state.endRoundVotes.length >= target) endRound('Round ended early by vote.')
    reply?.({ ok: true })
    emitAll()
  })

  socket.on('readyNextRound', (reply) => {
    setRoomFromSocket(socket)
    const player = state.players.find((item) => item.id === socket.id && !item.isComputer)
    if (!player || player.isSpectator || state.phase !== 'finished') {
      reply?.({ ok: false, error: 'Wait for the round to finish.' })
      return
    }
    if (!state.readyNextRoundIds.includes(player.id)) state.readyNextRoundIds.push(player.id)
    setPlayerActivity(player, 'ready')
    const readyPlayers = humanPlayers()
    state.readyNextRoundIds = state.readyNextRoundIds.filter((playerId) => readyPlayers.some((readyPlayer) => readyPlayer.id === playerId))
    state.log.push(`${player.name} is ready for the next round (${state.readyNextRoundIds.length}/${readyPlayers.length}).`)
    if (readyPlayers.length >= MIN_HUMANS_WITH_COMPUTER && state.readyNextRoundIds.length >= readyPlayers.length) {
      saveRoomScore(state)
      dealRound()
    }
    reply?.({ ok: true })
    emitAll()
  })

  socket.on('exchangeCard', (cardId, reply) => {
    setRoomFromSocket(socket)
    const player = state.players.find((item) => item.id === socket.id && !item.isComputer)
    if (state.paused) {
      reply?.({ ok: false, error: 'The game is paused.' })
      return
    }
    if (!player || player.isSpectator || state.phase !== 'exchange' || !state.exchange) {
      reply?.({ ok: false, error: 'No exchange is waiting for you.' })
      return
    }
    const requiredCard = requiredExchangeCard(player)
    if (!requiredCard) {
      reply?.({ ok: false, error: 'You are not part of this exchange.' })
      return
    }
    if (cardId !== requiredCard.id) {
      reply?.({
        ok: false,
        error: player.id === state.exchange.presidentId ? 'President must give the weakest card.' : 'Fool must give the strongest card.',
      })
      return
    }
    if (player.id === state.exchange.presidentId) state.exchange.presidentCardId = requiredCard.id
    if (player.id === state.exchange.foolId) state.exchange.foolCardId = requiredCard.id
    setPlayerActivity(player, 'exchanging')
    state.log.push(`${player.name} selected their exchange card.`)
    finishExchangeIfReady()
    reply?.({ ok: true })
    emitAll()
  })

  socket.on('passTurn', (reply) => {
    setRoomFromSocket(socket)
    const player = state.players.find((item) => item.id === socket.id && !item.isComputer)
    if (state.paused) {
      reply?.({ ok: false, error: 'The game is paused.' })
      return
    }
    if (!player || player.isSpectator || state.phase !== 'playing' || state.currentTurnId !== player.id) {
      reply?.({ ok: false, error: 'It is not your turn.' })
      return
    }
    if (!state.pile.length) {
      reply?.({ ok: false, error: 'Lead with a card before passing.' })
      return
    }
    const { closed } = passPlayer(player)
    reply?.({ ok: true })
    if (!closed) nextTurn(player.id)
    emitAll()
  })

  socket.on('sendChat', (message, reply) => {
    setRoomFromSocket(socket)
    const player = state.players.find((item) => item.id === socket.id && !item.isComputer)
    if (!player || player.isSpectator || player.finishedAt) {
      reply?.({ ok: false, error: 'Only active players can chat.' })
      return
    }
    const text = String(message || '').trim().slice(0, 180)
    if (!text) {
      reply?.({ ok: false, error: 'Enter a message.' })
      return
    }
    state.chat.push({
      id: `${Date.now()}-${socket.id}`,
      playerId: player.id,
      name: player.name,
      text,
      sentAt: new Date().toISOString(),
    })
    state.chat = state.chat.slice(-CHAT_LIMIT)
    setPlayerActivity(player, 'typing')
    reply?.({ ok: true })
    emitAll()
  })

  socket.on('playerActivity', (type) => {
    setRoomFromSocket(socket)
    const player = state.players.find((item) => item.id === socket.id && !item.isComputer)
    if (!player || player.isSpectator) return
    if (!['thinking', 'typing', 'selecting', 'ready', 'exchanging'].includes(type)) return
    setPlayerActivity(player, type)
    emitAll()
  })

  socket.on('setPaused', (paused, reply) => {
    setRoomFromSocket(socket)
    const nextPaused = Boolean(paused)
    if (state.paused === nextPaused) {
      reply?.({ ok: true })
      emitPauseState()
      emitAll()
      return
    }
    if (nextPaused) {
      state.paused = true
      state.pausedAt = Date.now()
      if (state.computerTurnTimer) {
        clearTimeout(state.computerTurnTimer)
        state.computerTurnTimer = null
      }
      state.log.push('Host paused the game.')
    } else {
      const pausedDuration = state.pausedAt ? Date.now() - state.pausedAt : 0
      if (state.turnStartedAt) state.turnStartedAt += pausedDuration
      state.paused = false
      state.pausedAt = null
      state.log.push('Host resumed the game.')
    }
    reply?.({ ok: true })
    emitPauseState()
    emitAll()
  })

  socket.on('kickPlayer', (playerId, reply) => {
    setRoomFromSocket(socket)
    const player = state.players.find((item) => item.id === playerId)
    if (!player || player.isComputer) {
      reply?.({ ok: false, error: 'That player cannot be kicked.' })
      return
    }
    removePlayerFromRoom(player.id, 'was kicked by the host')
    io.to(player.id).emit('lobbyReset', { roomCode: state.code })
    reply?.({ ok: true })
    emitAll()
  })

  socket.on('approveRejoin', (requestId, reply) => {
    setRoomFromSocket(socket)
    const request = state.pendingRejoins.find((item) => item.id === requestId)
    if (!request) {
      reply?.({ ok: false, error: 'That rejoin request is gone.' })
      return
    }
    const player = state.players.find((item) => item.id === request.playerId)
    const returningSocket = io.sockets.sockets.get(request.id)
    if (!player || player.connected || returningSocket?.data.roomCode !== state.code) {
      removePendingRejoin(request.id)
      returningSocket?.emit('rejoinDeclined', { roomCode: state.code, error: 'That seat is no longer available.' })
      reply?.({ ok: false, error: 'That player no longer has a seat.' })
      emitAll()
      return
    }
    const oldId = player.id
    player.id = request.id
    if (state.currentTurnId === oldId) state.currentTurnId = player.id
    if (state.pileOwnerId === oldId) state.pileOwnerId = player.id
    if (state.exchange?.presidentId === oldId) state.exchange.presidentId = player.id
    if (state.exchange?.foolId === oldId) state.exchange.foolId = player.id
    if (state.skipNotice?.playerId === oldId) state.skipNotice.playerId = player.id
    if (state.pileNotice?.playerId === oldId) state.pileNotice.playerId = player.id
    if (state.alertNotice?.playerId === oldId) state.alertNotice.playerId = player.id
    player.connected = true
    player.icon = request.icon
    player.color = request.color
    removePendingRejoin(request.id)
    state.log.push(`${player.name} was approved to rejoin.`)
    io.to(player.id).emit('rejoinApproved', { roomCode: state.code })
    io.to(player.id).emit('playerState', playerState(player))
    reply?.({ ok: true })
    emitAll()
  })

  socket.on('declineRejoin', (requestId, reply) => {
    setRoomFromSocket(socket)
    const request = state.pendingRejoins.find((item) => item.id === requestId)
    if (!request) {
      reply?.({ ok: false, error: 'That rejoin request is gone.' })
      return
    }
    removePendingRejoin(request.id)
    io.to(request.id).emit('rejoinDeclined', { roomCode: state.code })
    state.log.push(`${request.playerName}'s rejoin request was declined.`)
    reply?.({ ok: true })
    emitAll()
  })

  socket.on('updateMusic', (payload, reply) => {
    setRoomFromSocket(socket)
    const parsed = youtubeEmbedFromInput(typeof payload === 'object' && payload ? payload.source : payload)
    if (!parsed) {
      reply?.({ ok: false, error: 'Paste a valid YouTube video or playlist link.' })
      return
    }
    const title = String(typeof payload === 'object' && payload ? payload.title || '' : '').trim().slice(0, 60)
    state.music = {
      title: title || 'YouTube Music',
      embedUrl: parsed.embedUrl,
      source: parsed.source,
      updatedAt: Date.now(),
    }
    state.log.push(`Host changed the room music to ${state.music.title}.`)
    reply?.({ ok: true })
    emitAll()
  })

  socket.on('disconnect', () => {
    setRoomFromSocket(socket)
    const hadPendingRejoin = state.pendingRejoins.some((item) => item.id === socket.id)
    removePendingRejoin(socket.id)
    const player = state.players.find((item) => item.id === socket.id)
    if (player) {
      player.connected = false
      state.endRoundVotes = state.endRoundVotes.filter((playerId) => playerId !== player.id)
      state.readyNextRoundIds = state.readyNextRoundIds.filter((playerId) => playerId !== player.id)
      delete state.playerActivities[player.id]
      state.log.push(`${player.name} disconnected.`)
      emitAll()
    } else if (hadPendingRejoin) {
      emitAll()
    }
  })
})

setInterval(() => {
  for (const room of rooms.values()) {
    state = room
    if (state.phase !== 'playing' || !state.currentTurnId || !state.turnStartedAt) continue
    if (state.paused) continue
    if (Date.now() - state.turnStartedAt > TURN_SECONDS * 1000) {
      const player = state.players.find((item) => item.id === state.currentTurnId)
      if (player) {
        if (!state.pile.length || !passPlayer(player, 'timed out and passed').closed) nextTurn(player.id)
        emitAll()
      }
    }
  }
}, 1000)

httpServer.listen(PORT, '0.0.0.0', () => {
  console.log(`El Presidente realtime server on http://${lanAddress()}:${PORT}`)
})
