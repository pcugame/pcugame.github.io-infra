import { BuildReviewPanel } from '../../features/admin/build-reviews/BuildReviewPanel';
export default function AdminBuildReviewsPage() {
	return (
		<div className="admin-project-edit-page">
			<div className="admin-page-header">
				<div className="admin-page-header__text">
					<h1>게임·웹 빌드 검토</h1>
					<p>자동으로 판정하기 어려운 빌드가 접수 순으로 표시됩니다. 항목을 펼쳐 검사 결과를 확인하세요.</p>
				</div>
			</div>
			<BuildReviewPanel />
		</div>
	);
}
