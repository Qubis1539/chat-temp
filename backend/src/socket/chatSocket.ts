import type { Server, Socket } from 'socket.io'
import { DEFAULT_ROOM } from './chatTypes'
import type {
  ChatEncryptedMessage,
  ChatJoinAck,
  ChatJoinPayload,
  ChatMessage,
  ChatSendAck,
  ChatSendPayload,
  SocketChatData,
} from './chatTypes'
import { addSystemMessage, addUserMessage, getRoomHistory } from './chatService'
import { createDhServerHandshake, decryptText, encryptMessage } from './chatCrypto'

function isValidRoom(room: string): boolean {
  return room.trim().length >= 1 && room.trim().length <= 40
}

function isValidNickname(nickname: string): boolean {
  return nickname.trim().length >= 1 && nickname.trim().length <= 30
}

function emitEncryptedHistory(socket: Socket, room: string, sharedKey: Buffer) {
  const history = getRoomHistory(room)
  const encryptedHistory: ChatEncryptedMessage[] = history.map((message) =>
    encryptMessage(message, sharedKey),
  )
  socket.emit('chat:history', encryptedHistory)
}

function emitEncryptedMessageToRoom(io: Server, room: string, message: ChatMessage) {
  const memberIds = io.sockets.adapter.rooms.get(room)
  if (!memberIds) return

  for (const socketId of memberIds) {
    const memberSocket = io.sockets.sockets.get(socketId)
    if (!memberSocket) continue

    const memberData = memberSocket.data as SocketChatData
    const sharedKey = memberData.sharedKey
    if (!sharedKey) continue

    memberSocket.emit('chat:message', encryptMessage(message, sharedKey))
  }
}

export function registerChatHandlers(io: Server) {
  io.on('connection', (socket: Socket) => {
    const socketData = socket.data as SocketChatData
    if (!socketData.room) socketData.room = DEFAULT_ROOM

    socket.on(
      'chat:join',
      (payload: ChatJoinPayload, callback: (ack: ChatJoinAck) => void) => {
        try {
          const room = payload?.room?.toString?.() ?? ''
          const nickname = payload?.nickname?.toString?.() ?? ''
          const clientPublicKey = payload?.clientPublicKey?.toString?.() ?? ''

          if (!isValidRoom(room)) {
            callback({ ok: false, error: 'Некорректное имя комнаты' })
            return
          }
          if (!isValidNickname(nickname)) {
            callback({ ok: false, error: 'Некорректное имя' })
            return
          }

          const handshake = createDhServerHandshake(clientPublicKey)

          // Если пользователь переподключается/меняет комнату
          if (socketData.room && socketData.room !== room) {
            socket.leave(socketData.room)
          }

          socketData.room = room
          socketData.nickname = nickname
          socketData.sharedKey = handshake.sharedKey

          socket.join(room)

          callback({ ok: true, serverPublicKey: handshake.serverPublicKey })

          emitEncryptedHistory(socket, room, handshake.sharedKey)

          const systemMessage = addSystemMessage({
            room,
            text: `${nickname} присоединился(лась)`,
          })
          emitEncryptedMessageToRoom(io, room, systemMessage satisfies ChatMessage)
        } catch (e) {
          callback({
            ok: false,
            error: e instanceof Error ? e.message : 'Ошибка обработки join',
          })
        }
      },
    )

    socket.on(
      'chat:message',
      (payload: ChatSendPayload, callback: (ack: ChatSendAck) => void) => {
        try {
          const room = payload?.room?.toString?.() ?? ''

          if (!socketData.room || socketData.room !== room) {
            callback({ ok: false, error: 'Нет доступа к этой комнате' })
            return
          }
          if (!socketData.nickname) {
            callback({ ok: false, error: 'Сначала выполните join' })
            return
          }
          if (!socketData.sharedKey) {
            callback({ ok: false, error: 'Не установлен защищенный канал' })
            return
          }

          const decryptedText = decryptText(payload.encrypted, socketData.sharedKey)

          const message = addUserMessage({
            room,
            nickname: socketData.nickname,
            text: decryptedText,
          })

          emitEncryptedMessageToRoom(io, room, message satisfies ChatMessage)
          callback({ ok: true })
        } catch (e) {
          callback({
            ok: false,
            error: e instanceof Error ? e.message : 'Ошибка отправки сообщения',
          })
        }
      },
    )

    socket.on('disconnect', () => {
      const room = socketData.room
      const nickname = socketData.nickname
      if (!room || !nickname) return

      const systemMessage = addSystemMessage({
        room,
        text: `${nickname} вышел(ла)`,
      })
      emitEncryptedMessageToRoom(io, room, systemMessage satisfies ChatMessage)
    })
  })
}

