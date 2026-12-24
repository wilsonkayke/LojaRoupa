import {
  Boxes,
  ChartColumn,
  ClipboardList,
  Landmark,
  LayoutDashboard,
  Package,
  Receipt,
  Settings,
  ShoppingCart,
  Tags,
  Truck,
  UserCog,
  Users,
  type LucideIcon,
} from "lucide-react";
import type { Role } from "../../lib/auth";

export interface NavItem {
  label: string;
  icon: LucideIcon;
  /** Present only for implemented modules; items without href are shown as "Em breve". */
  href?: string;
  /** Only these profiles see the entry (UX only: the API enforces the same rule). Absent: everyone. */
  roles?: readonly Role[];
}

export interface NavGroup {
  label: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    label: "Principal",
    items: [
      { label: "Visão geral", icon: LayoutDashboard, href: "/admin" },
      { label: "PDV", icon: ShoppingCart, href: "/admin/pdv" },
      { label: "Caixa", icon: Landmark, href: "/admin/caixa" },
      { label: "Vendas", icon: Receipt, href: "/admin/vendas" },
      { label: "Pedidos", icon: ClipboardList },
    ],
  },
  {
    label: "Catálogo",
    items: [
      { label: "Produtos", icon: Package, href: "/admin/produtos" },
      { label: "Categorias", icon: Tags, href: "/admin/categorias" },
      { label: "Estoque", icon: Boxes, href: "/admin/estoque" },
    ],
  },
  {
    label: "Gestão",
    items: [
      { label: "Clientes", icon: Users },
      { label: "Entregas", icon: Truck },
      { label: "Funcionários", icon: UserCog, href: "/admin/funcionarios", roles: ["OWNER"] },
      { label: "Relatórios", icon: ChartColumn },
    ],
  },
  {
    label: "Sistema",
    items: [{ label: "Configurações", icon: Settings }],
  },
];

/** Active for the exact route and for its sub-routes (the dashboard only matches exactly). */
export function isNavActive(href: string, pathname: string): boolean {
  return href === pathname || (href !== "/admin" && pathname.startsWith(`${href}/`));
}

/** Groups with only the entries the profile may see; empty groups are dropped. */
export function navForRole(role: Role | undefined): NavGroup[] {
  return NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => !i.roles || (role !== undefined && i.roles.includes(role))) })).filter((g) => g.items.length > 0);
}
