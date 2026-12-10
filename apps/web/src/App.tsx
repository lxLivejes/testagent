import {
  ExperimentOutlined,
  FlagOutlined,
  HistoryOutlined,
  SettingOutlined,
} from '@ant-design/icons';
import { Layout, Menu, Typography } from 'antd';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import BaselinesPage from './pages/BaselinesPage';
import CasesPage from './pages/CasesPage';
import RunsPage from './pages/RunsPage';
import SettingsPage from './pages/SettingsPage';
import TrendsPage from './pages/TrendsPage';

const { Sider, Header, Content } = Layout;

const navItems = [
  { key: '/cases', label: '评测集', icon: <ExperimentOutlined /> },
  { key: '/runs', label: '执行记录', icon: <HistoryOutlined /> },
  { key: '/settings', label: '配置管理', icon: <SettingOutlined /> },
  { key: '/baselines', label: '基线管理', icon: <FlagOutlined /> },
];

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider theme="light" width={150} style={{ borderRight: '1px solid #f0f0f0' }}>
        <Menu
          className="app-menu"
          mode="inline"
          selectedKeys={[location.pathname]}
          items={navItems}
          onClick={({ key }) => navigate(key)}
          style={{ borderInlineEnd: 'none', paddingTop: 16 }}
        />
      </Sider>
      <Layout>
        <Header className="app-header">
          <Typography.Text type="secondary">评测运行、用例与基线管理</Typography.Text>
        </Header>
        <Content style={{ padding: 24 }}>
          <Routes>
            <Route path="/" element={<Navigate to="/cases" replace />} />
            <Route path="/runs" element={<RunsPage />} />
            <Route path="/trends" element={<TrendsPage />} />
            <Route path="/cases" element={<CasesPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/agents" element={<Navigate to="/settings" replace />} />
            <Route path="/baselines" element={<BaselinesPage />} />
            <Route path="*" element={<Navigate to="/cases" replace />} />
          </Routes>
        </Content>
      </Layout>
    </Layout>
  );
}
