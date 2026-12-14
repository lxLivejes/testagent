import {
  BookOutlined,
  ExperimentOutlined,
  FlagOutlined,
  HistoryOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { Button, Layout, Menu, Spin, Typography } from 'antd';
import { lazy, Suspense, useState } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';

// 页面按路由懒加载：ECharts 只被 /trends 使用，不进入首屏 chunk
const BaselinesPage = lazy(() => import('./pages/BaselinesPage'));
const CasesPage = lazy(() => import('./pages/CasesPage'));
const DocsPage = lazy(() => import('./pages/DocsPage'));
const RunsPage = lazy(() => import('./pages/RunsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const TrendsPage = lazy(() => import('./pages/TrendsPage'));

const { Sider, Header, Content } = Layout;

const navItems = [
  { key: '/cases', label: '评测集', icon: <ExperimentOutlined /> },
  { key: '/runs', label: '执行记录', icon: <HistoryOutlined /> },
  { key: '/settings', label: '配置管理', icon: <SettingOutlined /> },
  { key: '/baselines', label: '基线管理', icon: <FlagOutlined /> },
  { key: '/docs', label: '产品说明', icon: <BookOutlined /> },
];

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider
        theme="light"
        width={150}
        collapsedWidth={56}
        collapsible
        collapsed={collapsed}
        trigger={null}
        style={{ borderRight: '1px solid #f0f0f0' }}
      >
        <div className="app-sider-top">
          <Button
            type="text"
            className="app-collapse-btn"
            icon={collapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
            aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
            title={collapsed ? '展开侧边栏' : '收起侧边栏'}
            onClick={() => setCollapsed((value) => !value)}
          />
        </div>
        <Menu
          className="app-menu"
          mode="inline"
          selectedKeys={[location.pathname]}
          items={navItems}
          onClick={({ key }) => navigate(key)}
          style={{ borderInlineEnd: 'none' }}
        />
      </Sider>
      <Layout>
        <Header className="app-header">
          <Typography.Text type="secondary">评测运行、用例与基线管理</Typography.Text>
        </Header>
        <Content style={{ padding: 24 }}>
          <Suspense
            fallback={
              <div style={{ padding: 48, textAlign: 'center' }}>
                <Spin />
              </div>
            }
          >
            <Routes>
              <Route path="/" element={<Navigate to="/cases" replace />} />
              <Route path="/runs" element={<RunsPage />} />
              <Route path="/trends" element={<TrendsPage />} />
              <Route path="/cases" element={<CasesPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/agents" element={<Navigate to="/settings" replace />} />
              <Route path="/baselines" element={<BaselinesPage />} />
              <Route path="/docs" element={<DocsPage />} />
              <Route path="*" element={<Navigate to="/cases" replace />} />
            </Routes>
          </Suspense>
        </Content>
      </Layout>
    </Layout>
  );
}
