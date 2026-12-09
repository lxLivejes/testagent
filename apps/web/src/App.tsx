import { Layout, Menu, Typography } from 'antd';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import BaselinesPage from './pages/BaselinesPage';
import CasesPage from './pages/CasesPage';
import RunsPage from './pages/RunsPage';
import SettingsPage from './pages/SettingsPage';
import TrendsPage from './pages/TrendsPage';

const { Sider, Header, Content } = Layout;

const navItems = [
  { key: '/runs', label: '运行中心' },
  { key: '/trends', label: '趋势' },
  { key: '/cases', label: '评测集' },
  { key: '/settings', label: '配置' },
  { key: '/baselines', label: '基线' },
];

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider theme="light" width={220} style={{ borderRight: '1px solid #f0f0f0' }}>
        <div className="brand">
          <span className="brand-logo">A</span>
          <div>
            <strong>Agent 评测</strong>
          </div>
        </div>
        <Menu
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
          <Routes>
            <Route path="/" element={<Navigate to="/runs" replace />} />
            <Route path="/runs" element={<RunsPage />} />
            <Route path="/trends" element={<TrendsPage />} />
            <Route path="/cases" element={<CasesPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/agents" element={<Navigate to="/settings" replace />} />
            <Route path="/baselines" element={<BaselinesPage />} />
            <Route path="*" element={<Navigate to="/runs" replace />} />
          </Routes>
        </Content>
      </Layout>
    </Layout>
  );
}
