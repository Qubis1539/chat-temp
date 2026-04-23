export type ChatMessageKind = 'user' | 'system'

export type ChatRoomName = string
export type ChatNickname = string

export interface ChatMessage {
  kind: ChatMessageKind
  id: string
  room: ChatRoomName
  author: ChatNickname
  text: string
  createdAt: number
}

export interface ChatJoinPayload {
  room: ChatRoomName
  nickname: ChatNickname
  clientPublicKey: string
}

export interface ChatJoinAckOk {
  ok: true
  serverPublicKey: string
}

export interface ChatJoinAckError {
  ok: false
  error: string
}

export type ChatJoinAck = ChatJoinAckOk | ChatJoinAckError

export interface ChatSendPayload {
  room: ChatRoomName
  encrypted: ChatEncryptedText
}

export interface ChatSendAckOk {
  ok: true
}

export interface ChatSendAckError {
  ok: false
  error: string
}

export type ChatSendAck = ChatSendAckOk | ChatSendAckError

export interface ChatEncryptedText {
  iv: string
  ciphertext: string
}

export type ChatEncryptedMessage = Omit<ChatMessage, 'text'> & {
  text: ChatEncryptedText
}

export interface SocketChatData {
  room?: ChatRoomName
  nickname?: ChatNickname
  sharedKey?: Buffer
}

export const DEFAULT_ROOM = 'public'

