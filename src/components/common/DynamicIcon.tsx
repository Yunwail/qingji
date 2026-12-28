import {
  ArrowRightLeft,
  Award,
  BookOpen,
  Briefcase,
  Car,
  CreditCard,
  Gamepad2,
  Gift,
  HeartPulse,
  Home,
  Landmark,
  Laptop,
  Mail,
  MessageCircle,
  MoreHorizontal,
  Package,
  Percent,
  PlusCircle,
  ShoppingBag,
  SlidersHorizontal,
  Smartphone,
  TrendingUp,
  Utensils,
  Wallet,
  Wifi,
  type LucideIcon
} from 'lucide-react';

const ICON_MAP: Record<string, LucideIcon> = {
  Utensils,
  Car,
  ShoppingBag,
  Package,
  Home,
  Gamepad2,
  HeartPulse,
  BookOpen,
  Gift,
  Wifi,
  MoreHorizontal,
  Percent,
  Briefcase,
  Award,
  Laptop,
  TrendingUp,
  Mail,
  PlusCircle,
  MessageCircle,
  Smartphone,
  Landmark,
  Wallet,
  CreditCard,
  ArrowRightLeft,
  SlidersHorizontal
};

export const SELECTABLE_ICON_NAMES = Object.keys(ICON_MAP);

export function DynamicIcon({
  name,
  className = 'w-5 h-5',
  style
}: {
  name: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const Icon = ICON_MAP[name] ?? MoreHorizontal;
  return <Icon className={className} style={style} />;
}
