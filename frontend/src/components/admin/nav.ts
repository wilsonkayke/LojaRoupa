import {
  Boxes,
  ChartColumn,
  ClipboardList,
  LayoutDashboard,
  Package,
  Settings,
  ShoppingCart,
  Tags,
  Truck,
  UserCog,
  Users,
  type LucideIcon,
} from "lucide-react";

export interface NavItem {
  label: string;
  icon: LucideIcon;
  /** Present only for implemented modules; items without href are shown as "Em breve". */
  href?: string;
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
      { label: "PDV", icon: ShoppingCart },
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
      { label: "Funcionários", icon: UserCog },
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
