import { cn } from '@/lib/class-names'
import { BotAvatarTileFrame } from './BotAvatarTileFrame'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotAvatarLook } from './bot-avatar-image'
import { botRefKey, type BotOnHost } from '@/lib/bot-hosts'
import { botFallback } from '../../../../../shared/bots/bot-avatar-fallback'
import { parseBotAvatar, type BotMascotId } from '../../../../../shared/bot-avatar'
import { wornBotOutfit } from '../../../../../shared/bots/bot-avatar-outfit'
import type { BotOutfitArt, BotPictureSize } from './bot-mascot-look'
import {
  BotMascotBitmapTile,
  BotPictureGeneratingVeil,
  DressedBotMascotTile,
  OutfitArt
} from './BotMascotBitmapTile'
import { useBotPictureGenerating } from './avatar-generation-requests'
import { BotAvatarMotionCanvas } from '../avatar-motion/BotAvatarMotionCanvas'
import type { BotAvatarMotionState } from '../avatar-motion/avatar-motion-state'
import { useBotAvatarRig } from '../avatar-motion/bot-avatar-rig-cache'
import { useBotAvatarLiveState } from '../avatar-motion/use-bot-avatar-live-state'

type BotAvatarBot = Pick<Bot, 'id' | 'name' | 'avatar' | 'avatarColor' | 'avatarOutfit'> &
  Partial<Pick<Bot, 'avatarRevision' | 'folderWorkspaceId' | 'paused'>> &
  BotOnHost

function BotMascotAvatar({
  bot,
  id,
  size,
  className,
  style
}: {
  bot: BotAvatarBot
  id: BotMascotId
  size?: BotPictureSize
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  return (
    <DressedBotMascotTile
      id={id}
      color={bot.avatarColor}
      outfit={wornBotOutfit(bot.avatarOutfit)}
      size={size}
      generating={useBotPictureGenerating(bot)}
      className={cn('size-6 rounded-md', className)}
      style={style}
    />
  )
}

function BotLiveMotionAvatar({
  bot,
  rig,
  staticSrc,
  interactive,
  showMotionBadge,
  className,
  style
}: {
  bot: BotAvatarBot
  rig: ReturnType<typeof useBotAvatarRig>
  staticSrc: string | null
  interactive?: boolean
  showMotionBadge?: boolean
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  const liveState = useBotAvatarLiveState(bot)
  return (
    <BotAvatarMotionCanvas
      botKey={botRefKey(bot)}
      rig={rig}
      staticSrc={staticSrc}
      motionState={liveState}
      interactive={interactive}
      showMotionBadge={showMotionBadge}
      className={className}
      style={style}
    />
  )
}

function BotRigMotionAvatar({
  bot,
  rig,
  staticSrc,
  motionState,
  interactive,
  showMotionBadge,
  className,
  style
}: {
  bot: BotAvatarBot
  rig: ReturnType<typeof useBotAvatarRig>
  staticSrc: string | null
  motionState?: BotAvatarMotionState
  interactive?: boolean
  showMotionBadge?: boolean
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  if (motionState !== undefined) {
    return (
      <BotAvatarMotionCanvas
        botKey={botRefKey(bot)}
        rig={rig}
        staticSrc={staticSrc}
        motionState={motionState}
        interactive={interactive}
        showMotionBadge={showMotionBadge}
        className={className}
        style={style}
      />
    )
  }
  return (
    <BotLiveMotionAvatar
      bot={bot}
      rig={rig}
      staticSrc={staticSrc}
      interactive={interactive}
      showMotionBadge={showMotionBadge}
      className={className}
      style={style}
    />
  )
}

function BotCustomAvatar({
  bot,
  size,
  rig,
  motionState,
  interactive,
  showMotionBadge,
  className,
  style
}: {
  bot: BotAvatarBot
  size?: BotPictureSize
  rig: ReturnType<typeof useBotAvatarRig>
  motionState?: BotAvatarMotionState
  interactive?: boolean
  showMotionBadge?: boolean
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  const look = useBotAvatarLook(bot, size)
  const generating = useBotPictureGenerating(bot)
  if (!generating && (rig || look.src)) {
    return (
      <BotRigMotionAvatar
        bot={bot}
        rig={rig}
        staticSrc={look.src}
        motionState={motionState}
        interactive={interactive}
        showMotionBadge={showMotionBadge}
        className={className}
        style={style}
      />
    )
  }
  return (
    <BotAvatarTile
      src={look.src}
      outfit={look.outfit}
      fallback={botFallback(bot)}
      className={className}
      style={style}
      generating={generating}
    />
  )
}

/** The bot's picture, else its emoji, else its initial; veiled with a spinner while a new one is being
 *  made for it, from a picker open or closed. */
export function BotAvatar({
  bot,
  size,
  motionState,
  interactive,
  showMotionBadge,
  className,
  style
}: {
  bot: BotAvatarBot
  /** 'large' for a picture over about 48 px, so an outfit draws its large art. */
  size?: BotPictureSize
  /** Optional explicit OBA 6-state override (static previews/settings); defaults to live runtime state. */
  motionState?: BotAvatarMotionState
  /** Enables playful click wink/ear-bounce interaction (default true). */
  interactive?: boolean
  /** Overrides built-in Canvas OBA corner badge visibility (defaults to auto-hide when an external status badge/cutout is present). */
  showMotionBadge?: boolean
  className?: string
  style?: React.CSSProperties
}): React.JSX.Element {
  const rig = useBotAvatarRig(bot)
  const generating = useBotPictureGenerating(bot)
  if (rig && !generating) {
    return (
      <BotRigMotionAvatar
        bot={bot}
        rig={rig}
        staticSrc={null}
        motionState={motionState}
        interactive={interactive}
        showMotionBadge={showMotionBadge}
        className={className}
        style={style}
      />
    )
  }
  const parsed = parseBotAvatar(bot.avatar)
  if (parsed?.kind === 'mascot') {
    return (
      <BotMascotAvatar bot={bot} id={parsed.id} size={size} className={className} style={style} />
    )
  }
  return (
    <BotCustomAvatar
      bot={bot}
      size={size}
      rig={rig}
      motionState={motionState}
      interactive={interactive}
      showMotionBadge={showMotionBadge}
      className={className}
      style={style}
    />
  )
}

/** A bot on another computer, by the avatar its mail carried: its mascot or emoji, else its initial
 *  (an upload stays on that computer). */
export function CarriedBotAvatar({
  name,
  avatar,
  className
}: {
  name: string
  avatar: string | null
  className?: string
}): React.JSX.Element {
  const parsed = parseBotAvatar(avatar)
  if (parsed?.kind === 'mascot') {
    return (
      <BotMascotBitmapTile
        id={parsed.id}
        color={null}
        className={cn('size-6 rounded-md', className)}
      />
    )
  }
  return <BotAvatarTile src={null} fallback={botFallback({ name, avatar })} className={className} />
}

/** The tile itself, for a picture not yet saved to a bot (the New bot dialog); `outfit` draws over it. */
export function BotAvatarTile({
  src,
  fallback,
  outfit,
  className,
  style,
  generating = false
}: {
  src: string | null
  fallback: React.ReactNode
  outfit?: BotOutfitArt | null
  className?: string
  style?: React.CSSProperties
  /** A new picture is being made: a light veil with a spinner, the current face still showing. */
  generating?: boolean
}): React.JSX.Element {
  return (
    <BotAvatarTileFrame src={src} fallback={fallback} className={className} style={style}>
      {src && outfit ? <OutfitArt art={outfit} /> : null}
      {generating ? <BotPictureGeneratingVeil /> : null}
    </BotAvatarTileFrame>
  )
}
