import { ReactNode, useContext, useEffect, useState } from 'react'
import { PageContainer, ProLayout, RouteContext } from '@ant-design/pro-components'
import { App, Avatar, Breadcrumb, Dropdown, Space, Tag, theme } from 'antd'
import {
  ApartmentOutlined,
  ApiOutlined,
  DashboardOutlined,
  EditOutlined,
  ExperimentOutlined,
  FileSearchOutlined,
  LogoutOutlined,
  PartitionOutlined,
  SafetyOutlined,
  TeamOutlined,
  TransactionOutlined,
} from '@ant-design/icons'
import { logout, Me } from './api'
import { BRAND, Logo, SUBTITLE } from './branding'
import Agents from './pages/Agents'
import AuditLogs from './pages/AuditLogs'
import Dashboard from './pages/Dashboard'
import DataSources from './pages/DataSources'
import PointsLedger from './pages/PointsLedger'
import Segments from './pages/Segments'
import Staff from './pages/Staff'
import Texts from './pages/Texts'
import TrialSettings from './pages/TrialSettings'
import UsersTable from './pages/UsersTable'
import { LEAF_TIER, ROLE_LABEL } from './util'

interface MenuRoute {
  path: string
  name: string
  icon: ReactNode
}

// 菜单按角色裁剪（只是辅助：权限以服务端校验为准）。
function routesFor(me: Me): MenuRoute[] {
  if (me.role === 'agent') {
    const senior = !!me.agent && me.agent.tier !== LEAF_TIER
    return [
      { path: '/users', name: '我的账号', icon: <TeamOutlined /> },
      // 总代 / 省代可以开通、查看本人名下更低级别的代理；市代没有下级代理
      ...(senior ? [{ path: '/agents', name: '下级代理', icon: <ApartmentOutlined /> }] : []),
      {
        path: '/segments',
        name: senior ? '编号划拨' : '编号流水',
        icon: <PartitionOutlined />,
      },
      { path: '/points-ledger', name: '积分流水', icon: <TransactionOutlined /> },
    ]
  }
  const routes: MenuRoute[] = [
    { path: '/dashboard', name: '概览', icon: <DashboardOutlined /> },
    { path: '/users', name: '用户管理', icon: <TeamOutlined /> },
    { path: '/agents', name: '代理管理', icon: <ApartmentOutlined /> },
    { path: '/segments', name: '号段管理', icon: <PartitionOutlined /> },
    { path: '/points-ledger', name: '积分流水', icon: <TransactionOutlined /> },
    { path: '/trial', name: '体验期设置', icon: <ExperimentOutlined /> },
    { path: '/data-sources', name: '数据源', icon: <ApiOutlined /> },
    { path: '/texts', name: '文案编辑', icon: <EditOutlined /> },
    { path: '/audit-logs', name: '操作日志', icon: <FileSearchOutlined /> },
  ]
  if (me.role === 'super') {
    routes.push({ path: '/staff', name: '管理员与授权', icon: <SafetyOutlined /> })
  }
  return routes
}

function renderPage(pathname: string, me: Me): ReactNode {
  switch (pathname) {
    case '/dashboard':
      return <Dashboard />
    case '/users':
      return <UsersTable me={me} />
    case '/agents':
      return <Agents me={me} />
    case '/segments':
      return <Segments me={me} />
    case '/data-sources':
      return <DataSources />
    case '/points-ledger':
      return <PointsLedger me={me} />
    case '/trial':
      return <TrialSettings />
    case '/texts':
      return <Texts />
    case '/audit-logs':
      return <AuditLogs />
    case '/staff':
      return <Staff />
    default:
      return null
  }
}

// 当前页面记在地址栏 hash 里（如 /admin/#/users）：刷新停在原页面，链接也能直接分享。
// 用 hash 而不是路径，后端只需返回 /admin/ 一个入口，不用改路由。
function hashPath(): string {
  return window.location.hash.replace(/^#/, '') || ''
}

function useHashPath(routes: MenuRoute[]): [string, (p: string) => void] {
  const fallback = routes[0].path
  const pick = () => {
    const h = hashPath()
    // 地址栏里是本角色看不到的页面（或空）时回到第一个菜单
    return routes.some((r) => r.path === h) ? h : fallback
  }
  const [pathname, setPathname] = useState(pick)

  useEffect(() => {
    const onChange = () => setPathname(pick())
    window.addEventListener('hashchange', onChange)
    return () => window.removeEventListener('hashchange', onChange)
    // routes 只随角色变化，登录期间不变
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fallback])

  // 修正无效 hash，让地址栏与实际页面一致（replace 不新增历史记录）
  useEffect(() => {
    if (hashPath() !== pathname) {
      window.history.replaceState(null, '', '#' + pathname)
    }
  }, [pathname])

  const go = (p: string) => {
    if (p !== hashPath()) window.location.hash = p
    setPathname(p)
  }
  return [pathname, go]
}

// 顶栏右侧：角色标签 + 头像下拉（用户名、退出登录）
// compact：手机顶栏空间不够，只放头像，用户名和角色在下拉菜单里看
function HeaderActions({ me, onLogout, compact }: { me: Me; onLogout: () => void; compact?: boolean }) {
  const { token } = theme.useToken()
  const roleLabel = ROLE_LABEL[me.role] ?? me.role
  return (
    <Space size={12}>
      {!compact && (
        <Tag bordered={false} color="blue" style={{ marginInlineEnd: 0 }}>
          {roleLabel}
        </Tag>
      )}
      <Dropdown
        placement="bottomRight"
        trigger={['click']}
        arrow
        menu={{
          selectedKeys: [],
          items: [
            {
              key: 'who',
              disabled: true,
              label: (
                <span style={{ color: token.colorTextSecondary }}>
                  {me.username}（{roleLabel}）
                </span>
              ),
            },
            { type: 'divider' },
            { key: 'logout', icon: <LogoutOutlined />, label: '退出登录', onClick: onLogout },
          ],
        }}
      >
        <Space style={{ cursor: 'pointer' }}>
          <Avatar size="small" style={{ backgroundColor: token.colorPrimary }}>
            {me.username.slice(0, 1).toUpperCase()}
          </Avatar>
          {!compact && <span>{me.username}</span>}
        </Space>
      </Dropdown>
    </Space>
  )
}

// 桌面端：内容区顶部的吸顶顶栏（侧边布局本身不画顶栏）。
// 手机端用 ProLayout 自带的顶栏（带菜单按钮），这里不再画。
function AppHeader({ title, actions }: { title?: string; actions: ReactNode }) {
  const { isMobile } = useContext(RouteContext)
  const { token } = theme.useToken()
  if (isMobile) return null
  return (
    <div
      style={{
        position: 'sticky',
        top: 0,
        zIndex: 19,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 16,
        height: 56,
        padding: '0 24px',
        background: token.colorBgContainer,
        borderBottom: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <Breadcrumb items={[{ title }]} />
      {actions}
    </div>
  )
}

// 桌面端页面名已在顶栏面包屑里，内容区不再重复大标题；
// 手机端没有面包屑，保留页面标题。
function PageBody({ title, children }: { title?: string; children: ReactNode }) {
  const { isMobile } = useContext(RouteContext)
  return (
    <PageContainer header={{ title }} pageHeaderRender={isMobile ? undefined : false}>
      {children}
    </PageContainer>
  )
}

function Footer() {
  const { token } = theme.useToken()
  return (
    <div
      style={{
        padding: '16px 24px',
        textAlign: 'center',
        color: token.colorTextDescription,
        fontSize: token.fontSizeSM,
      }}
    >
      {BRAND} &copy; {new Date().getFullYear()}
    </div>
  )
}

export default function MainLayout({ me, onLoggedOut }: { me: Me; onLoggedOut: () => void }) {
  const { message } = App.useApp()
  const routes = routesFor(me)
  const [pathname, go] = useHashPath(routes)
  // 侧栏折叠状态由这里控制：手机上它是抽屉，点菜单后要主动收起（ProLayout 手机断点为 768px 以下）
  const isPhone = () => window.matchMedia('(max-width: 767px)').matches
  const [collapsed, setCollapsed] = useState(isPhone)
  const title = routes.find((r) => r.path === pathname)?.name

  useEffect(() => {
    document.title = `${title ? title + ' - ' : ''}${BRAND} ${SUBTITLE}`
  }, [title])

  const handleLogout = async () => {
    await logout()
    message.success('已退出登录')
    // 下次登录从默认页开始，不沿用上一个账号停留的页面
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
    document.title = `${BRAND} ${SUBTITLE}`
    onLoggedOut()
  }

  const actions = <HeaderActions me={me} onLogout={handleLogout} />
  const compactActions = <HeaderActions me={me} onLogout={handleLogout} compact />

  return (
    <ProLayout
      title={BRAND}
      logo={<Logo />}
      layout="side"
      navTheme="light"
      siderWidth={240}
      fixSiderbar
      fixedHeader
      collapsed={collapsed}
      onCollapse={setCollapsed}
      token={{
        pageContainer: {
          paddingInlinePageContainerContent: 24,
          paddingBlockPageContainerContent: 16,
        },
      }}
      route={{ path: '/', routes }}
      location={{ pathname }}
      menuItemRender={(item, dom) => (
        <a
          href={'#' + item.path}
          onClick={(e) => {
            // 保留 Ctrl/⌘ 点击在新标签打开
            if (e.metaKey || e.ctrlKey || e.shiftKey || !item.path) return
            e.preventDefault()
            go(item.path)
            if (isPhone()) setCollapsed(true)
          }}
        >
          {dom}
        </a>
      )}
      // 只在手机端出现（桌面侧边布局不画顶栏）：放用户菜单
      headerContentRender={() => (
        <div style={{ display: 'flex', justifyContent: 'flex-end', paddingInlineEnd: 8 }}>
          {compactActions}
        </div>
      )}
      footerRender={() => <Footer />}
    >
      <AppHeader title={title} actions={actions} />
      <PageBody title={title}>{renderPage(pathname, me)}</PageBody>
    </ProLayout>
  )
}
