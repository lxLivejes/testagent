import { useQuery } from '@tanstack/react-query';
import { Layout, Menu, Space, Tag, Typography } from 'antd';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { api } from './api';
import AgentsPage from './pages/AgentsPage';
import BaselinesPage from './pages/BaselinesPage';
import CasesPage from './pages/CasesPage';
import RunsPage from './pages/RunsPage';
import TrendsPage from './pages/TrendsPage';

const { Sider, Header, Content } = Layout;

const navItems = [
  { key: '/runs', label: '运行中心' },
  { key: '/trends', label: '趋势' },
  { key: '/cases', label: '评测集' },
  { key: '/agents', label: 'Agent 配置' },
  { key: '/baselines', label: '基线' },
];

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const health = useQuery({
    queryKey: ['health'],
    queryFn: api.health,
    refetchInterval: 10000,
    retry: false,
  });

  const up = Boolean(health.data?.ok && health.data.db);

  return (
    <Layout style={{ minHeight: '100vh' }}>
      <Sider theme="light" width={220} style={{ borderRight: '1px solid #f0f0f0' }}>
        <div className="brand">
          <span className="brand-logo">A</span>
          <div>
            <strong>Agent 评测</strong>
            <div className="brand-sub">Fastify · React · PG</div>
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
          <Space>
            <Tag color={up ? 'green' : health.isError ? 'red' : 'default'}>
              {up ? 'API + DB 正常' : '服务检查中'}
            </Tag>
          </Space>
        </Header>
        <Content style={{ padding: 24 }}>
          <Routes>
            <Route path="/" element={<Navigate to="/runs" replace />} />
            <Route path="/runs" element={<RunsPage />} />
            <Route path="/trends" element={<TrendsPage />} />
            <Route path="/cases" element={<CasesPage />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/baselines" element={<BaselinesPage />} />
            <Route path="*" element={<Navigate to="/runs" replace />} />
          </Routes>
        </Content>
      </Layout>
    </Layout>
  );
}
